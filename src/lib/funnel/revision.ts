/**
 * POST-DELIVERY REVISIONS — «تعديلات لحد ما ترضى» finally has a mechanism.
 *
 * Merge phase 3 (owner decision #3, SALES_MERGE_PLAN.md): the bridge has no
 * revise endpoint — a delivered CV is edited by a HUMAN designer. Before this
 * module, a client who received their auto-delivered CV and answered "في غلطة
 * في الاسم" was talking to the generic sales AI, which could sympathize but
 * had no way to make the fix happen. Now the request becomes a priority
 * designer task the moment it is recognized:
 *
 *   client (bought via the funnel, ≤30 days) says "عدّلوا كذا"
 *     → tasks/funnel_rev_<conversationId> (high priority, free — the purchase
 *       covers it), linked to the conversation
 *     → client is acknowledged immediately
 *     → admins are paged to assign a designer (the existing designer-task
 *       WhatsApp alerts take over from assignment onwards)
 *
 * Repeat requests UPDATE the same task (append the new ask, reopen as
 * `revision` if it was done) — one thread of truth per conversation, never a
 * pile of duplicate tasks. conv.revisionRequests is incremented so the
 * existing too_many_revisions escalation rule sees funnel revisions too.
 *
 * The recognizer is deliberately narrow: explicit revision verbs / mistake
 * nouns only, and only on conversations where the funnel actually delivered.
 * Anything it declines falls through to the normal AI pipeline unchanged.
 */

import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';

/** After this window a "تعديل" is a new sale conversation, not a free fix. */
const REVISION_WINDOW_DAYS = 30;

/** Above this the auto-ack stands down — a genuinely unhappy client needs a
 *  person. MUST match escalation-service's MAX_REVISION_REQUESTS (3): when the
 *  two disagreed (this was 5), the recognizer kept cheerfully acking a
 *  clearly-looping client whom the too_many_revisions rule wanted escalated. */
const MAX_AUTO_REVISIONS = 3;

// Explicit revision intent only. Guarded traps: "من غير" means "without" (not
// "change"); "بدل ما" means "instead of" (not "replace"); "زودني" is "give me"
// (not "add to the CV"); "غلطت" is the client's OWN mistake ("انا غلطت في
// الرقم"), not a defect in the file; and DENIALS — "مفيش غلط" / "لا خطأ" /
// "مش غلط" are the client saying everything is FINE, the exact opposite of a
// revision request. "مش صح/مش مظبوط" added — a genuine correction phrased
// without any imperative verb.
const NO_MISTAKE = '(?<!مفيش\\s)(?<!مافيش\\s)(?<!مفيش)(?<!مافيش)(?<!لا\\s)(?<!مش\\s)(?<!بدون\\s)';
const REVISION_INTENT_RE = new RegExp(
  'تعديل|تعدل|عدل|عدّل|اعدل|أعدل|عدلي|صحح|صحّح|صلح|صلّح|امسح|شيل|شيلي|زود(?!ني)|زوّد(?!ني)|ضيف|اضف|أضف|ضيفي'
  + '|(?<!من\\s)(?<!من)غير|غيّر|بدل(?!\\s*ما)|بدّل'
  + `|${NO_MISTAKE}غلط(?!ت)|${NO_MISTAKE}خطأ`
  + '|مكتوب غلط|مش صح|مش صحيح|مش مظبوط',
);

const TEMPLATE_TASK_TYPE: Record<string, string> = {
  ats: 'سيرة ذاتية (ATS)',
  standard: 'سيرة ذاتية (Standard)',
  gulf: 'سيرة ذاتية بنمط الخليج',
  europass: 'سيرة ذاتية بنمط Europass',
};

/**
 * Recognize a revision request on a funnel-delivered CV and turn it into a
 * priority designer task. Returns true when it fully handled the turn (task
 * booked + client acknowledged) — the caller must then skip the AI pipeline.
 * Any false return means "not mine": the normal pipeline continues untouched.
 */
export async function maybeCreateFunnelRevisionTask(p: {
  conversationId: string;
  waId: string;
  clientName?: string;
  messageText: string;
}): Promise<boolean> {
  const text = (p.messageText || '').trim();
  // An essay is a conversation, not a task note — let the AI talk it through.
  if (!text || text.length > 500) return false;
  if (!REVISION_INTENT_RE.test(text)) return false;

  const db = getAdminDb();
  const convRef = db.collection('whatsapp_conversations').doc(p.conversationId);
  const snap = await convRef.get();
  if (!snap.exists) return false;
  const conv = snap.data() || {};

  // Only clients the FUNNEL delivered to — everyone else's "عدّل" belongs to
  // the normal sales/edit flow. Escalated threads are a human's; an auto-ack
  // on top of a fresh escalation would be two contradictory voices.
  if (conv.funnelCvDelivered !== true) return false;
  if (conv.escalated === true || conv.optedOut === true) return false;
  // An explicitly paused AI must not speak through THIS side door either.
  if (conv.aiPaused === true) return false;
  // A thread a HUMAN owns (took over from the AI) or recently replied in is
  // theirs — an auto-ack on top of a moderator mid-conversation is two voices,
  // and maybe they are negotiating a PAID edit. Same 6h rule the AI pipeline
  // uses. The task is not booked either: the human decides what this is.
  const humanOwned = conv.assignedToAi !== true
    && typeof conv.assignedModerator === 'string'
    && conv.assignedModerator !== ''
    && conv.assignedModerator !== 'AI';
  const lastHumanMs = (conv.lastHumanReplyAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
  if (humanOwned || (lastHumanMs && Date.now() - lastHumanMs < 6 * 3600_000)) return false;
  const paidMs = (conv.funnelPaidAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
  if (!paidMs || Date.now() - paidMs > REVISION_WINDOW_DAYS * 86_400_000) return false;
  const priorRevisions = typeof conv.revisionRequests === 'number' ? conv.revisionRequests : 0;
  if (priorRevisions >= MAX_AUTO_REVISIONS) {
    // Stand down — but COUNT it first. This module is the counter's only
    // writer, so refusing to increment here froze it at exactly the
    // too_many_revisions threshold's boundary (the rule fires on >3) and the
    // escalation could never trigger. With the truthful count, the AI
    // pipeline that runs next calls detectEscalation, sees the 4th request,
    // and hands the client to a human.
    try {
      await convRef.set({ revisionRequests: FieldValue.increment(1), updatedAt: Timestamp.now() }, { merge: true });
    } catch { /* non-fatal */ }
    return false;
  }

  const now = Timestamp.now();
  const taskDocId = `funnel_rev_${p.conversationId}`;
  const vars = (conv.funnelState as { vars?: Record<string, string> } | undefined)?.vars || {};
  const svcType = TEMPLATE_TASK_TYPE[vars.cvTemplate || ''] || 'تعديل/تحسين السيرة';
  const svcLanguage = vars.cvLanguage === 'en' ? 'إنجليزي' : vars.cvLanguage === 'both' ? 'ثنائي (ع+E)' : 'عربي';
  const clientName = (typeof conv.clientName === 'string' && conv.clientName) || p.clientName || p.conversationId;
  const clientPhone = (typeof conv.clientPhone === 'string' && conv.clientPhone) || p.conversationId;
  const request = text.slice(0, 400);
  const taskRef = db.collection('tasks').doc(taskDocId);

  try {
    await taskRef.create({
      taskId: String(Date.now()),
      clientName,
      clientPhone,
      services: [{
        type: svcType,
        language: svcLanguage,
        deliveryTime: '24 ساعة',
        notes: `✍️ تعديل على سيرة اتسلّمت من الفانل (التاسك الأصلي: funnel_${p.conversationId}). طلب العميل: «${request}»`,
      }],
      financialCurrency: 'EGP',
      // FREE — «تعديلات لحد ما ترضى» is part of what they already paid for.
      // paymentStatus 'paid' (nothing owed) so the delivery gate never blocks
      // the designer from sending the fixed file.
      financialTotal: 0,
      financialPaid: 0,
      financialRemaining: 0,
      paymentStatus: 'paid',
      designerId: '',
      moderatorId: '',
      status: 'new',
      // A paying customer holding a wrong CV outranks new work.
      priority: 'high',
      taskDate: now,
      dueDate: Timestamp.fromMillis(now.toMillis() + 24 * 3600_000),
      notes: `✍️ طلب تعديل من عميل الفانل — «${request}». التسليم الأصلي كان أوتوماتيك؛ التعديل بيتنفذ يدويًا ويتبعت في المحادثة المرتبطة.`,
      conversationId: p.conversationId,
      conversationLinkSource: 'auto',
      hasUnlinkedPayment: false,
      isExternalTask: false,
      createdAt: now,
      updatedAt: now,
      createdBy: 'funnel-revision',
      createdVia: 'funnel-revision',
    });
  } catch (err: unknown) {
    const code = (err as { code?: number | string })?.code;
    const exists = code === 6 || code === 'ALREADY_EXISTS' || /already exists/i.test(String((err as Error)?.message));
    if (!exists) {
      // Could not book the work — do NOT ack the client with a promise the
      // system can't track. The AI pipeline answers instead.
      console.error('[funnel-revision] task create failed — standing down:', err);
      return false;
    }
    // Same client, another request → ONE task, appended. Reopen if finished.
    try {
      const existing = await taskRef.get();
      const t = existing.data() || {};
      const prevNotes = typeof t.notes === 'string' ? t.notes : '';
      await taskRef.update({
        notes: `${prevNotes}\n➕ طلب إضافي (${new Date().toISOString().slice(0, 10)}): «${request}»`.slice(0, 4000),
        priority: 'high',
        ...(t.status === 'done' || t.status === 'cancelled' ? { status: 'revision' } : {}),
        updatedAt: now,
      });
    } catch (updErr) {
      console.error('[funnel-revision] task append failed — standing down:', updErr);
      return false;
    }
  }

  // ── Acknowledge the client (this IS the turn's reply) ────────────────
  try {
    const { sendTextMessage } = await import('@/lib/whatsapp-api');
    const { saveOutboundMessage } = await import('@/lib/whatsapp/messages');
    const ack = 'تمام يا فندم ✍️ سجّلت طلب التعديل وهيتنفذ في أقرب وقت، وهبعتلك النسخة المعدّلة هنا 🤍';
    const wa = await sendTextMessage(p.waId, ack);
    // `ai-` prefix is load-bearing — anything else reads as a HUMAN reply and
    // reassigns the thread (see unlock-core.ts).
    await saveOutboundMessage({ to: p.waId, type: 'text', content: { text: ack }, waMessageId: wa, sentBy: 'ai-funnel-revision' });
  } catch (ackErr) {
    // The task exists either way; a failed ack is a missed nicety, not a
    // reason to un-book the work.
    console.warn('[funnel-revision] client ack failed (non-fatal):', ackErr);
  }

  // ── Conversation stamps ──────────────────────────────────────────────
  // revisionRequests feeds detectEscalation's too_many_revisions rule, so a
  // client stuck in fix-after-fix ends up with a human automatically.
  try {
    await convRef.set({
      revisionRequests: FieldValue.increment(1),
      lastRevisionRequestAt: now,
      linkedTaskId: taskDocId,
      updatedAt: now,
    }, { merge: true });
  } catch { /* non-fatal */ }

  // ── Page the team — a designer must be assigned by a human ───────────
  try {
    const { sendPushToUsers } = await import('@/lib/push-fcm');
    await sendPushToUsers({
      userIds: [],
      title: '✍️ طلب تعديل على سيرة الفانل',
      body: `${clientName} عايز تعديل: «${request.slice(0, 80)}» — التاسك جاهز ومحتاج تعيين مصمم`,
      conversationId: p.conversationId,
      event: 'whatsapp_low_confidence',
      includeAdmins: true,
    });
  } catch { /* non-fatal */ }
  try {
    const admins = await db.collection('users').where('role', '==', 'admin').limit(3).get();
    for (const a of admins.docs) {
      await db.collection('notifications').add({
        userId: a.id,
        title: '✍️ طلب تعديل — فانل',
        message: `${clientName} طلب تعديل على سيرته المتسلّمة أوتوماتيك: «${request.slice(0, 120)}» — عيّن مصمم على التاسك.`,
        type: 'task',
        link: `/dashboard/tasks/${taskDocId}`,
        isRead: false,
        createdAt: now,
      });
    }
  } catch { /* non-fatal */ }

  console.log(`[funnel-revision] ✅ ${p.conversationId}: revision task ${taskDocId} booked («${request.slice(0, 60)}»)`);
  return true;
}
