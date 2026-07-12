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

  // SHIFT-BASED ASSIGNMENT (priority)
  let moderators = await (async () => {
    try {
      const { getShiftConfig, getCurrentShiftSlot } = await import('@/lib/shift-service');
      const config = await getShiftConfig();
      const { day, shift } = getCurrentShiftSlot(config);
      if (!shift) return null;
      const onShift = usersSnap.docs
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
          maxDailyTasks: (doc.data().maxDailyTasks as number) || 20,
          serviceExpertise: (doc.data().serviceExpertise as string[]) || [],
        }));
      return onShift.length > 0 ? onShift : null;
    } catch {
      return null;
    }
  })();

  // Fallback: online moderators (lastSeenAt < 10min)
  if (!moderators) {
    const tenMinutesAgo = Timestamp.fromMillis(Date.now() - 10 * 60 * 1000);
    moderators = usersSnap.docs
      .filter(doc => !doc.data().isTrainee)
      .filter(brandOk)
      .filter(doc => {
        const lastSeen = doc.data().lastSeenAt as typeof Timestamp.prototype | undefined;
        return lastSeen && lastSeen.toMillis() > tenMinutesAgo.toMillis();
      })
      .map(doc => ({
        id: doc.id,
        uid: (doc.data().uid as string) || doc.id,
        name: doc.data().name as string,
        maxDailyTasks: (doc.data().maxDailyTasks as number) || 20,
        serviceExpertise: (doc.data().serviceExpertise as string[]) || [],
      }));
  }

  // Hybrid mode: round-robin between online moderators + AI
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

  if (moderators.length === 0) return null;

  const activeConvsSnap = await db.collection('whatsapp_conversations')
    .where('status', '==', 'active')
    .get();

  const convCountByModerator: Record<string, number> = {};
  activeConvsSnap.docs.forEach(doc => {
    const assignedId = doc.data().assignedModerator;
    if (assignedId) {
      convCountByModerator[assignedId] = (convCountByModerator[assignedId] || 0) + 1;
    }
  });

  if (settings.distributionMode === 'round_robin') {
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
  }

  // Load-based
  const scored = moderators
    .map(m => ({ ...m, activeConvs: convCountByModerator[m.uid] || 0 }))
    .filter(m => m.activeConvs < m.maxDailyTasks)
    .sort((a, b) => a.activeConvs - b.activeConvs);

  if (scored.length === 0) return null;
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
