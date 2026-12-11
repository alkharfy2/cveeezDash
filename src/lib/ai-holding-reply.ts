import { assertRecipientNotSuppressed, recipientSuppression } from './gateway/suppression';
/**
 * HOLDING REPLY + MORNING QUEUE — what the AI says when it gets stuck at 3am.
 *
 * The safety guards (hallucination, repeat-loop, low confidence) all do the right thing by
 * REFUSING to send a bad reply — but their fallback is "save a suggestion and ping an admin",
 * which assumes somebody is awake to read it. With the AI running 16:00→08:00 alone, that
 * assumption is gone: the customer just gets silence, which is how the worst cases in the
 * transcripts looked (34.5h with no answer; six conversations ending on an unanswered customer
 * message, one of them literally "خلاص").
 *
 * Owner decision (2026-08-04): say something honest, flag the conversation, and put it at the
 * FRONT of the morning queue.
 *
 * This never sends the AI's blocked draft — that content is exactly what was judged unsafe.
 * It sends a short fixed line that promises nothing except a human follow-up.
 */

import { getDb, Timestamp } from './whatsapp/db';

/** Why the AI stood down. Stored for the morning triage view. */
export type AiStuckReason =
  | 'hallucination_guard'
  | 'repeat_loop'
  | 'low_confidence'
  | 'no_human_available';

/**
 * "هرجعلك حالاً" was a promise nothing in the system keeps.
 *
 * Live proof (audit of 2026-08-04→06): a client asked «كم التكلفة؟» at 01:42, got this
 * line, and was never answered — his conversation is STILL the only entry in the morning
 * queue two days later. The queue is a dashboard badge; no cron, no push and no
 * auto-resume ever works it, so "حالاً" is the one word here that was certainly false.
 *
 * What is left is honest and still holds the client: acknowledge, and commit to the
 * NEXT WORKING MORNING — a promise the morning-review badge can actually keep.
 */
// Every clause here has to be something the system actually does. An earlier draft
// added «ولو مستعجل اكتبلي "مستعجل"» — and "مستعجل" is not an escalation keyword
// (adding it would drag every rush-order BUYER out of the sales flow), so that
// sentence would have been a brand-new broken promise inside the fix for broken
// promises. What survives: an honest reason, a morning commitment the review badge
// can keep, and the one phrase that IS wired to reach a person.
const HOLDING_TEXT =
  'محتاج أتأكد من النقطة دي كويس عشان مديكش معلومة غلط 🙏\n'
  + 'هيتراجعلك عليها ويجيلك الرد أول ما الشغل يبدأ الصبح — ولو محتاج حد يكلمك دلوقتي اكتبلي "عايز أكلم حد".';

/**
 * One holding message per conversation per this window. Without it, a customer who keeps typing
 * into a stuck conversation would receive the same apology on every message — which is precisely
 * the repeat-spam problem the guards exist to prevent.
 */
const HOLDING_COOLDOWN_MS = 6 * 60 * 60 * 1000;

export interface HoldingReplyResult {
  sent: boolean;
  reason: string;
}

/**
 * Send the holding line (if not recently sent), mark the conversation for human pickup, and
 * queue it for the morning. Entirely best-effort: this runs on a path that has ALREADY decided
 * not to reply, so any failure here must leave that decision untouched rather than throw.
 */
export async function sendHoldingReplyAndQueue(params: {
  conversationId: string;
  waId: string;
  reason: AiStuckReason;
}): Promise<HoldingReplyResult> {
  const { conversationId, waId, reason } = params;
  try {
    const db = getDb();
    const convRef = db.collection('whatsapp_conversations').doc(conversationId);
    const snap = await convRef.get();
    const data = snap.data() || {};

    // Never talk over a live human.
    if (data.escalated === true && data.assignedModerator && data.assignedModerator !== 'AI') {
      return { sent: false, reason: 'human_already_assigned' };
    }
    if ((await recipientSuppression({ collection: 'whatsapp_conversations', conversationId, db })).suppressed) return { sent: false, reason: 'opted_out' };

    // CLAIM the cooldown slot atomically BEFORE sending. Read-then-send-then-write let two
    // concurrent runs (webhook retry, or two guards tripping on the same turn) both observe an
    // empty cooldown and both apologise to the customer.
    const claimed = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(convRef);
      const lastHoldingMs =
        (fresh.data()?.aiHoldingReplyAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
      if (lastHoldingMs && Date.now() - lastHoldingMs < HOLDING_COOLDOWN_MS) return false;
      tx.set(convRef, { aiHoldingReplyAt: Timestamp.now() }, { merge: true });
      return true;
    });

    if (claimed) {
      const { sendTextMessage } = await import('./whatsapp-api');
      const { saveOutboundMessage } = await import('./whatsapp-firestore');
      await assertRecipientNotSuppressed({ collection: 'whatsapp_conversations', conversationId, db });
      const waMessageId = await sendTextMessage(waId, HOLDING_TEXT);
      await saveOutboundMessage({
        to: waId,
        type: 'text',
        content: { text: HOLDING_TEXT },
        waMessageId,
        sentBy: 'ai-holding',
      });
    }

    // Flag for pickup either way — the cooldown only suppresses the MESSAGE, never the queueing.
    await convRef.set({
      needsCoverage: true,
      coverageSince: data.coverageSince ?? Timestamp.now(),
      needsMorningReview: true,
      aiStuckReason: reason,
      aiStuckAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    }, { merge: true });

    // ── Make the queue AUDIBLE ────────────────────────────────────────────────
    // The client has now been told a person will come back to them in the morning.
    // The only thing carrying that promise used to be a badge in the conversation
    // list — and the live audit found exactly one conversation in that queue, put
    // there at 01:42 and still unanswered two days later. A badge nobody opens is
    // not a follow-up mechanism. Push it, bounded by the same 6h cooldown that
    // governs the client-facing message (so this fires at most once per
    // conversation per 6 hours, only when we actually promised something).
    if (claimed) {
      try {
        const { sendPushToUsers } = await import('./push-fcm');
        await sendPushToUsers({
          userIds: [],
          title: '🌙 الـAI وقف ووعد العميل بردّ الصبح',
          body: `محادثة ${conversationId} محتاجة ردّ بشري (${reason}) — العميل مستني`,
          conversationId,
          event: 'whatsapp_low_confidence',
          includeAdmins: true,
        });
      } catch { /* non-fatal */ }
      try {
        const admins = await db.collection('users').where('role', '==', 'admin').limit(3).get();
        for (const a of admins.docs) {
          await db.collection('notifications').add({
            userId: a.id,
            title: '🌙 محادثة محتاجة مراجعة الصباح',
            message: `الـAI مقدرش يرد بثقة (${reason}) وقال للعميل إن حد هيرد عليه الصبح — المحادثة ${conversationId} مستنية.`,
            type: 'whatsapp',
            link: `/dashboard/whatsapp?conversation=${conversationId}`,
            isRead: false,
            createdAt: Timestamp.now(),
          });
        }
      } catch { /* non-fatal */ }
    }

    // Night-shift observability: one counter doc the dashboard can read to answer
    // "what did the AI do while I was asleep?" without scanning conversations.
    try {
      const { FieldValue } = await import('firebase-admin/firestore');
      const day = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(new Date());
      await db.collection('ai_night_activity').doc(day).set({
        [`stuck.${reason}`]: FieldValue.increment(1),
        stuckTotal: FieldValue.increment(1),
        updatedAt: Timestamp.now(),
      }, { merge: true });
    } catch { /* non-fatal */ }

    console.log(
      `[ai-holding] ${conversationId} held (${reason})` +
      (claimed ? ' — holding reply sent' : ' — message suppressed by cooldown, still queued'),
    );
    return { sent: claimed, reason: claimed ? 'sent' : 'cooldown_queued_only' };
  } catch (err) {
    console.error('[ai-holding] failed (non-fatal):', err);
    return { sent: false, reason: 'error' };
  }
}
