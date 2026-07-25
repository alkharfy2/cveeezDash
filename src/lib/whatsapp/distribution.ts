import { getDb, Timestamp } from './db';
import { getDistributionSettings, type DistributionSettings } from './settings';
import { assignModerator } from './conversations';
import { canAccessBrand } from './brand-access';

// `brand` (optional): only assign to moderators allowed on that brand. Omit = any moderator (legacy).
export async function findBestModerator(brand?: string): Promise<{ id: string; name: string; isAi?: boolean } | null> {
  const db = getDb();
  const settings = await getDistributionSettings();
  if (!settings.distributionEnabled) return null;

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

  const moderators = roster.list;

  if (moderators.length === 0) {
    // Owner decision (2026-07-25): the AI covers the NIGHT. It does not cover a
    // daytime hole — that would put the AI in front of customers during working
    // hours, which is exactly the complaint this work is fixing.
    if (roster.shift === 'night' || roster.shift === null) {
      return { id: 'AI', name: 'AI Assistant', isAi: true };
    }
    // Morning/evening with an empty roster is an operational fault (e.g. the sole
    // evening moderator was deactivated). Leave the conversation UNASSIGNED so it
    // stays visible in every moderator's queue, and make the gap loud.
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
): Promise<{ id: string; name: string; isAi?: boolean } | null> {
  const moderator = await findBestModerator(brand);
  if (!moderator) return null;

  if (moderator.isAi) {
    const db = getDb();
    await db.collection('whatsapp_conversations').doc(conversationId).update({
      assignedToAi: true,
      assignedModerator: 'AI',
      assignedModeratorName: 'AI Assistant',
      updatedAt: Timestamp.now(),
    });
    return moderator;
  }

  await assignModerator(conversationId, moderator.id, moderator.name);
  return moderator;
}

export async function updateModeratorLastSeen(userId: string): Promise<void> {
  const db = getDb();
  await db.collection('users').doc(userId).update({
    lastSeenAt: Timestamp.now(),
  });
}

// Re-export DistributionSettings for consumers that import from this module
export type { DistributionSettings };
