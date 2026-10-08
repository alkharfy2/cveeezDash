import { assignmentLogFields } from '@/lib/whatsapp/assignment-log';
import { getDb, Timestamp } from './db';
import { getDistributionSettings, type DistributionSettings } from './settings';
import { assignModerator } from './conversations';
import { canAccessBrand } from './brand-access';
import { isLocked, type OwnableConversation } from './ownership';
import { officialLine, type OfficialLineId } from './official-line';
import { CHANNELS } from '../channel-config';

// `brand` (optional): only assign to moderators allowed on that brand. Omit = any moderator (legacy).
export async function findBestModerator(
  brand?: string,
  // Collection the conversation being assigned lives in. Only the backlog guard uses
  // it: a moderator's unread count has to be measured against the SAME channel they
  // are about to receive another conversation on.
  convCollection: string = 'whatsapp_conversations',
  // Moderators who must not receive this conversation — e.g. the one escalation is taking
  // it away from. Without this the rotation could hand it straight back to them.
  opts: { excludeUids?: readonly string[] } = {},
): Promise<{ id: string; name: string; isAi?: boolean } | null> {
  const db = getDb();
  const settings = await getDistributionSettings();
  if (!settings.distributionEnabled) return null;
  const excluded = new Set((opts.excludeUids ?? []).filter(Boolean));

  const usersSnap = await db.collection('users')
    .where('isActive', '==', true)
    .where('role', '==', 'moderator')
    .get();

  // Brand gate: a scoped moderator is only eligible for their own brands (Phase-6 per-brand distribution).
  const brandOk = (d: FirebaseFirestore.QueryDocumentSnapshot): boolean =>
    !brand || canAccessBrand({ role: 'moderator', allowedBrands: d.data().allowedBrands as string[] | undefined }, brand);

  // SHIFT-BASED ASSIGNMENT — the ONLY way a human gets a conversation.
  //
  // There is deliberately NO "anyone online in the last 10 minutes" fallback.
  // That fallback was the direct cause of moderators being handed conversations
  // outside their shift: it fired for a guaranteed 8 hours every day, because no
  // active moderator is rostered on the `night` slot (00:00–08:00 Cairo), and it
  // performed zero shift checks. Owner decision (2026-07-25): the AI covers the
  // NIGHT; a daytime gap is parked and logged. Either way work never leaks onto
  // off-shift staff.
  const roster = await (async () => {
    try {
      const { getShiftConfig, getCurrentShiftSlot } = await import('@/lib/shift-service');
      const config = await getShiftConfig();
      const { day, shift } = getCurrentShiftSlot(config);
      if (!shift) return { shift: null as string | null, list: [] };
      const list = usersSnap.docs
        .filter(doc => !doc.data().isTrainee)
        .filter(doc => !excluded.has(doc.id) && !excluded.has(String(doc.data().uid || '')))
        .filter(brandOk)
        .filter(doc => {
          const schedule = doc.data()?.shiftSchedule;
          return schedule?.[day]?.[shift] === true;
        })
        .map(doc => ({
          id: doc.id,
          uid: (doc.data().uid as string) || doc.id,
          name: doc.data().name as string,
          // `maxOpen` (not `maxDailyTasks`) — see the load-based block below for why.
          // Absent = uncapped, which is the correct default until it is configured.
          maxOpen: (doc.data().maxOpen as number | undefined) ?? null,
          serviceExpertise: (doc.data().serviceExpertise as string[]) || [],
        }));
      return { shift: shift as string | null, list };
    } catch (err) {
      // Fail CLOSED: if the shift config can't be read we must not fall back to
      // "assign to whoever is around" — that is the bug this replaced. Treat it
      // like an unknown slot (not like night) so we don't hand the day to the AI.
      console.error('[distribution] shift lookup failed', err);
      return { shift: 'unknown' as string | null, list: [] };
    }
  })();

  let moderators = roster.list;

  // ─── BACKLOG GUARD ────────────────────────────────────────────────────────
  //
  // Stop feeding a moderator who is not keeping up. At `maxUnanswered` (default 5) they
  // are skipped; once they clear one and drop to 4 they are eligible again — the
  // hysteresis the owner asked for falls out of the threshold, no extra state needed.
  //
  // The case this exists for: someone stops working mid-shift without saying so. The old
  // behaviour kept handing them conversations, and by the time anyone noticed a dozen
  // customers had been waiting for hours.
  //
  // The metric is `unreadCount > 0` — conversations the moderator has not OPENED. That
  // is the owner's original wording ("لو المودريتور في رسالة لسه مقراهاش ميتعينش له
  // رسالة تانية"), and it is the only signal here that an automation cannot forge:
  //   - `lastMessageDirection == 'inbound'` looks right but ANY outbound flips it to
  //     'outbound' (messages.ts:338), including a smart-follow-up nudge or a broadcast.
  //     A moderator who had gone silent would have their counter quietly drained by the
  //     follow-up engine and start receiving work again while customers still waited —
  //     exactly the trap already documented for `needsCoverage` in messages.ts.
  //   - `status` is written once and never cleared (8,660 of 8,768 are 'active'), so
  //     anything derived from it measures tenure, not backlog.
  // `unreadCount` is only ever cleared by a human opening the conversation.
  //
  // Counted against the collection being distributed: gateway conversations live in
  // `gateway_conversations`, so counting the official collection would have reported 0
  // for a moderator drowning in gateway threads.
  if (moderators.length > 0) {
    const backlog = await Promise.all(
      moderators.map(async (m) => {
        const agg = await db.collection(convCollection)
          .where('assignedModerator', '==', m.uid)
          .where('unreadCount', '>', 0)
          .count()
          .get();
        return { uid: m.uid, unanswered: agg.data().count };
      }),
    ).catch((err) => {
      // Missing index or a transient failure must not stop distribution entirely —
      // fall through with no backlog data and assign as before.
      console.error('[distribution] backlog count failed — guard skipped', err);
      return null;
    });

    if (backlog) {
      const limit = settings.maxUnanswered ?? 5;
      const byUid = new Map(backlog.map((b) => [b.uid, b.unanswered]));
      const free = moderators.filter((m) => (byUid.get(m.uid) ?? 0) < limit);
      if (free.length > 0) {
        if (free.length < moderators.length) {
          const benched = moderators.filter((m) => !free.includes(m))
            .map((m) => `${m.name}(${byUid.get(m.uid)})`).join(', ');
          console.log(`[distribution] backlog guard benched: ${benched} — limit ${limit}`);
        }
        moderators = free;
      } else {
        // Everyone is over the limit. Do NOT park the customer — hand it to whoever is
        // least behind and make the overload visible.
        const leastBehind = [...moderators].sort(
          (a, b) => (byUid.get(a.uid) ?? 0) - (byUid.get(b.uid) ?? 0),
        )[0];
        console.error(
          `[distribution] ALL on-shift moderators are over the ${limit}-unanswered limit — ` +
          `assigning to the least behind (${leastBehind.name}: ${byUid.get(leastBehind.uid)})`,
        );
        moderators = [leastBehind];
      }
    }
  }

  if (moderators.length === 0) {
    // Owner decision (2026-07-25): the AI covers the NIGHT. It does not cover a
    // daytime hole — that would put the AI in front of customers during working
    // hours, which is exactly the complaint this work is fixing.
    if (roster.shift === 'night' || roster.shift === null) {
      return { id: 'AI', name: 'AI Assistant', isAi: true };
    }
    // Owner decision (2026-08-04) — REVERSES the above for the EVENING only: the evening
    // moderators quit, and that shift carries 66.5% of inbound messages and 70% of new leads.
    // Leaving it unassigned was measurably losing customers, so an empty evening roster now
    // goes to the AI too.
    //
    // Gated on the AI being switched ON. Handing a thread to a disabled AI would be strictly
    // WORSE than leaving it unassigned: nobody would reply AND it would no longer show up as
    // an unassigned conversation in the moderators' queues.
    if (roster.shift === 'evening' && settings.eveningAiEnabled) {
      const { getWhatsAppSettings } = await import('./settings');
      const aiSettings = await getWhatsAppSettings().catch(() => null);
      if (aiSettings?.aiEnabled) {
        console.log('[distribution] empty evening roster → AI cover (eveningAiEnabled)');
        return { id: 'AI', name: 'AI Assistant', isAi: true };
      }
      console.error(
        '[distribution] empty evening roster and the AI is DISABLED — leaving unassigned so it stays visible',
      );
    }
    // Morning (or evening with the AI off) with an empty roster is an operational fault.
    // Leave the conversation UNASSIGNED so it stays visible in every moderator's queue,
    // and make the gap loud.
    console.error(
      `[distribution] no moderator rostered for the '${roster.shift}' shift — conversation left unassigned`,
    );
    return null;
  }

  // Hybrid mode: round-robin across the ON-SHIFT moderators. `hybridIncludeAi` now
  // defaults to false — the AI gets the night via the early-return above and must not
  // also hold a permanent daytime slot (with one evening moderator that was ~50% of
  // evening leads going to the AI).
  if (settings.distributionMode === 'hybrid') {
    const slots: Array<{ type: 'moderator' | 'ai'; id: string; name: string }> = moderators.map(m => ({
      type: 'moderator' as const,
      id: m.uid,
      name: m.name,
    }));

    if (settings.hybridIncludeAi) {
      slots.push({ type: 'ai', id: 'AI', name: 'AI Assistant' });
    }

    if (slots.length === 0) return null;

    const lastSlotSnap = await db.collection('whatsapp_settings').doc('hybridRotation').get();
    const lastIndex = lastSlotSnap.exists ? (lastSlotSnap.data()?.lastIndex ?? -1) : -1;
    const nextIndex = (lastIndex + 1) % slots.length;
    const chosen = slots[nextIndex];

    await db.collection('whatsapp_settings').doc('hybridRotation').set({
      lastIndex: nextIndex,
      lastAssigneeId: chosen.id,
      lastAssigneeName: chosen.name,
      lastAssigneeType: chosen.type,
      slotsCount: slots.length,
      slotsList: slots.map(s => `${s.type}:${s.id}`),
      updatedAt: Timestamp.now(),
    });

    if (chosen.type === 'ai') {
      return { id: 'AI', name: 'AI Assistant', isAi: true };
    }
    return { id: chosen.id, name: chosen.name };
  }

  const rotate = async () => {
    const lastAssignSnap = await db.collection('whatsapp_settings').doc('lastAssigned').get();
    const lastAssignedId = lastAssignSnap.exists ? lastAssignSnap.data()?.moderatorId : null;
    const lastIdx = moderators.findIndex(m => m.uid === lastAssignedId);
    const nextIdx = (lastIdx + 1) % moderators.length;
    const chosen = moderators[nextIdx];

    await db.collection('whatsapp_settings').doc('lastAssigned').set({
      moderatorId: chosen.uid,
      updatedAt: Timestamp.now(),
    });
    return { id: chosen.uid, name: chosen.name };
  };

  if (settings.distributionMode === 'round_robin') return rotate();

  // ─── Load-based: fewest CURRENTLY-BUSY conversations wins ──────────────────
  //
  // Two things were wrong here and both made this mode a trap rather than a
  // feature (it is one dropdown click away in /dashboard/whatsapp/settings):
  //
  // 1. It scanned every `status=='active'` conversation on EVERY inbound message.
  //    `status` is written once and never cleared, so that is 8,660 document
  //    reads per new conversation in production — latency and cost on the hot
  //    receive path. Replaced with one `count()` aggregate per on-shift
  //    moderator (≤ ~6 of them), billed at 1 read per 1,000 docs counted.
  //
  // 2. It compared that LIFETIME count against `maxDailyTasks` — a designer
  //    field that leaks onto moderator docs with a default of 5. Every moderator
  //    is permanently over it (Girgis: 124 vs 5), so the filter emptied the pool
  //    and the whole team stopped receiving conversations. Capacity is now
  //    opt-in via `maxOpen`, and it is measured over the same 24h window rather
  //    than over all history.
  //
  // This query needs the (assignedModerator ASC, lastMessageAt ASC) composite index
  // declared in firestore.indexes.json. Until it is DEPLOYED every count throws
  // FAILED_PRECONDITION — so a failure must never degrade into "everyone scores the
  // same", which would make sort() stable-pick moderators[0] and silently funnel
  // 100% of conversations to the moderator with the lowest document id.
  const busyCutoff = Timestamp.fromMillis(Date.now() - 24 * 60 * 60 * 1000);
  const loads = await Promise.all(
    moderators.map(async (m) => {
      const agg = await db.collection('whatsapp_conversations')
        .where('assignedModerator', '==', m.uid)
        .where('lastMessageAt', '>=', busyCutoff)
        .count()
        .get();
      return { ...m, activeConvs: agg.data().count };
    }),
  ).catch((err) => {
    console.error('[distribution] load counts failed (missing index?) — falling back to rotation', err);
    return null;
  });

  // Fall back to fair rotation rather than a degenerate all-equal sort.
  if (!loads) return rotate();

  const withCapacity = loads.filter(m => m.maxOpen == null || m.activeConvs < m.maxOpen);
  // If everyone is at capacity we still assign to the least-loaded rather than
  // dropping the customer on the floor — a parked queue needs the Phase-4
  // reclaim cron before it is safe to leave conversations unassigned.
  const scored = (withCapacity.length > 0 ? withCapacity : loads)
    .sort((a, b) => a.activeConvs - b.activeConvs);

  return { id: scored[0].uid, name: scored[0].name };
}

export async function autoAssignConversation(
  conversationId: string,
  brand?: string, // restrict to moderators allowed on this brand (official cveeez path passes 'cveeez')
  opts: {
    /** Where the conversation lives. PromptMaster's official line = sales_whatsapp_conversations. */
    collection?: string;
    /**
     * May the AI become the owner when nobody is rostered? True for Cveeez (the night/evening
     * AI sells CVs end-to-end). False for PromptMaster: that AI only drafts suggestions, so
     * an "AI-owned" thread would have nobody answering it. Left unassigned instead, the
     * thread stays visible to every moderator and the next inbound flags it for coverage.
     */
    allowAi?: boolean;
  } = {},
): Promise<{ id: string; name: string; isAi?: boolean } | null> {
  const collection = opts.collection || 'whatsapp_conversations';
  const allowAi = opts.allowAi ?? true;
  // ── حارس القفل (سياسة الحصرية، أغسطس 2026) ────────────────────────────────
  // العميل اللي اشترى محادثته ملك المودريتور اللي باعله، ومفيش توزيع تلقائي بيلمسها.
  //
  // الحارس هنا مش في المنادي عن قصد: ده نقطة الاختناق الوحيدة لكل توزيع تلقائي،
  // فأي مسار جديد يتكتب بكرة بيبقى محمي من غير ما حد يفتكر. المسارات الحالية
  // بتتفادى المقفولة صدفة (شرطها `!assignedModerator` والمقفولة عندها صاحب)،
  // والصدفة دي مش ضمان.
  const db = getDb();
  try {
    const snap = await db.collection(collection).doc(conversationId).get();
    const conv = (snap.data() || {}) as OwnableConversation & { ownerModeratorName?: string };
    if (isLocked(conv)) {
      console.log(`[distribution] ${conversationId} مقفولة على ${conv.ownerModerator} — مفيش إعادة توزيع`);
      return { id: conv.ownerModerator as string, name: conv.ownerModeratorName || 'صاحب المحادثة' };
    }
  } catch (err) {
    // فشل القراءة ما يصحّش يوقف التوزيع كله — بس لازم يبان، لأنه معناه إن محادثة
    // مقفولة ممكن تعدّي الحارس دلوقتي.
    console.error(`[distribution] lock check failed for ${conversationId} — proceeding unguarded`, err);
  }

  // The backlog guard counts each moderator's unread threads in THIS collection —
  // the same reason assignGatewayConversation passes gateway_conversations.
  const moderator = await findBestModerator(brand, collection);
  if (!moderator) return null;

  if (moderator.isAi) {
    if (!allowAi) return null;
    const db = getDb();
    await db.collection(collection).doc(conversationId).update({
      assignedToAi: true,
      ...assignmentLogFields('AI', 'ai_takeover'),
      assignedModerator: 'AI',
      assignedModeratorName: 'AI Assistant',
      updatedAt: Timestamp.now(),
    });
    return moderator;
  }

  await assignModerator(conversationId, moderator.id, moderator.name, collection, 'new_conversation');
  return moderator;
}

/**
 * توزيع + تنبيهات رسالة واردة على خط رسمي **مالوش AI بيبيع لوحده** (برومبت ماستر).
 *
 * نفس التلات حالات اللي في بلوك سيفيز في `ai-handler.ts` بالحرف — من غير تجارب A/B ولا
 * تسليم الـAI، لأن دول خاصين بالـAI اللي بيبيع السي في:
 *   1. محادثة جديدة محدش ماسكها → توزيع (الشيفت + حارس التراكم + البراند) وتنبيه اللي استلم.
 *   2. محادثة ليها صاحب بني آدم → تنبيه صاحبها.
 *   3. غير كده → تنبيه الإدارة.
 *
 * اللينك فيه `channel` عشان رقم موجود على الخطين (عميل كلّم سيفيز وبرومبت ماستر) يفتح
 * المحادثة الصح، مش اللي الليسنر التاني لقاها الأول.
 */
export async function distributeOfficialInbound(params: {
  lineId: OfficialLineId;
  conversationId: string;
  clientLabel: string;
  messageText: string;
}): Promise<void> {
  const line = officialLine(params.lineId);
  const db = getDb();
  const snap = await db.collection(line.conversations).doc(params.conversationId).get();
  const conv = snap.data();
  if (!conv) return;

  const { sendPushToUsers } = await import('@/lib/push-fcm');
  const lineLabel = CHANNELS[line.id].label;
  const link = `/dashboard/whatsapp?conversation=${encodeURIComponent(params.conversationId)}&channel=${line.id}`;
  const preview = params.messageText ? params.messageText.slice(0, 100) : 'رسالة جديدة';

  if (!conv.assignedModerator && (conv.messageCount || 0) <= 1) {
    const assigned = await autoAssignConversation(params.conversationId, line.brand, {
      collection: line.conversations,
      allowAi: false,
    });
    if (assigned && !assigned.isAi) {
      console.log(`[distribution] ${line.id} ${params.conversationId} → ${assigned.name}`);
      await db.collection('notifications').add({
        userId: assigned.id,
        title: `💬 محادثة جديدة · ${lineLabel}`,
        message: `تم تعيينك على محادثة ${params.clientLabel}`,
        type: 'whatsapp_assignment',
        link,
        read: false,
        createdAt: Timestamp.now(),
      });
      await sendPushToUsers({
        userIds: [assigned.id],
        title: `💬 محادثة جديدة · ${lineLabel}`,
        body: `${params.clientLabel}: ${preview}`,
        conversationId: params.conversationId,
        link,
        event: 'whatsapp_assignment',
        includeAdmins: true,
      });
      return;
    }
    // Nobody rostered → it stays unassigned (visible to every moderator); tell the admins.
  } else if (conv.assignedModerator && conv.assignedModerator !== 'AI') {
    await sendPushToUsers({
      userIds: [conv.assignedModerator as string],
      title: `💬 ${params.clientLabel} · ${lineLabel}`,
      body: preview,
      conversationId: params.conversationId,
      link,
      event: 'whatsapp_message',
      includeAdmins: true,
    });
    return;
  }

  await sendPushToUsers({
    userIds: [],
    title: `💬 ${params.clientLabel} · ${lineLabel}`,
    body: preview,
    conversationId: params.conversationId,
    link,
    event: 'whatsapp_message',
    includeAdmins: true,
  });
}

export async function updateModeratorLastSeen(userId: string): Promise<void> {
  const db = getDb();
  await db.collection('users').doc(userId).update({
    lastSeenAt: Timestamp.now(),
  });
}

// Re-export DistributionSettings for consumers that import from this module
export type { DistributionSettings };
