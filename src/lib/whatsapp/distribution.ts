import { gatewayLogRef } from '@/lib/sanad/gateway/ids';
import { getBrandRegistry } from '../brands/server';
import { assignConversation, readAssignmentRoster } from './assign';
import { canAccessBrand } from './brand-access';
import { planPick, stateAfterPick } from './distribution-pick';
import { getDb, Timestamp } from './db';
import { getDistributionSettings, type DistributionSettings } from './settings';
import { isLocked } from './ownership';
import { officialLine, type OfficialLineId } from './official-line';
import { CHANNELS } from '../channel-config';

// Compatibility picker for transfers; AUTO commits the choice with its brand counter.
export async function findBestModerator(
  brand?: string,
  // Kept for existing callers; fairness state is shared by brand across channels.
  convCollection: string = 'whatsapp_conversations',
  // Moderators who must not receive this conversation — e.g. the one escalation is taking
  // it away from. Without this the rotation could hand it straight back to them.
  opts: { excludeUids?: readonly string[] } = {},
): Promise<{ id: string; name: string; isAi?: boolean } | null> {
  const db = getDb();
  const registryBrand = (await getBrandRegistry()).find(b => b.id === (brand || 'cveeez'));
  if (registryBrand?.status === 'stopped') return null;
  const settings = await getDistributionSettings();
  if (!settings.distributionEnabled) return null;
  const nowMs = Date.now();
  const brandId = brand || 'cveeez';
  const roster = (await readAssignmentRoster(db, brandId, nowMs))
    .filter(u => !opts.excludeUids?.includes(u.uid) && canAccessBrand(u, brandId) && (!Array.isArray(registryBrand?.whoReplies) || registryBrand.whoReplies.includes(u.uid)));
  // The pick takes the turn: transfers/handoffs/escalations walk the same rotation as new
  // conversations (assistants included). Before, the choice was never recorded, so a cron
  // moving several conversations in one run handed every one of them to the same person.
  const stateRef = db.collection('distribution_state').doc(brandId);
  const chosen = roster.length ? await db.runTransaction(async tx => {
    const state = (await tx.get(stateRef)).data() || {};
    const plan = planPick(roster, state, brandId);
    if (plan.chosen) tx.set(stateRef, { ...stateAfterPick(state, plan.chosen.uid, plan.rotation, nowMs), updatedAt: Timestamp.now() });
    return plan.chosen;
  }) : null;
  if (chosen) return { id: chosen.uid, name: chosen.name };
  const { canAiTakeOver } = await import('./ai-policy');
  const lineId = brand === 'promptmaster' ? 'promptmaster' : 'cveeez';
  const ai = await canAiTakeOver(lineId, nowMs);
  return ai.ok ? { id: 'AI', name: 'AI Assistant', isAi: true } : null;
}

export async function autoAssignConversation(
  conversationId: string,
  brand?: string, // restrict to moderators allowed on this brand (official cveeez path passes 'cveeez')
  opts: {
    /** Where the conversation lives. PromptMaster's official line = sales_whatsapp_conversations. */
    collection?: string;
    /**
     * May the AI become the owner when nobody is eligible? True for Cveeez inside the AI
     * night window with no active human. False for PromptMaster: that AI only drafts suggestions, so
     * an "AI-owned" thread would have nobody answering it. Left unassigned instead, the
     * thread stays visible to every moderator and the next inbound flags it for coverage.
     */
    allowAi?: boolean;
  } = {},
): Promise<{ id: string; name: string; isAi?: boolean } | null> {
  const collection = opts.collection || 'whatsapp_conversations';
  const allowAi = opts.allowAi ?? true;
  const db = getDb();
  if ((await getBrandRegistry()).find(b => b.id === (brand || 'cveeez'))?.status === 'stopped') return null;
  const settings = await getDistributionSettings();
  if (!settings.distributionEnabled) return null;
  const roster = await readAssignmentRoster(db, brand || 'cveeez', Date.now());
  const result = await db.runTransaction(async tx => {
    const result = await assignConversation(db, {
      collection, conversationId, to: 'AUTO', brand: brand || 'cveeez', roster, reason: 'new_conversation',
      guard: c => !c.assignedModerator || isLocked(c), transaction: tx,
    });
    if (result.changed) tx.update(db.collection(collection).doc(conversationId), {
      ...result.ownershipFields,
      needsCoverage: false, coverageSince: null, coveredBy: [], updatedAt: Timestamp.now(),
    });
    return result;
  });
  if ((result.changed || result.reason === 'locked_owner') && result.assignedTo) {
    // Return the transaction result without a second conversation read.
    return { id: result.assignedTo, name: result.assignedName || result.assignedTo };
  }
  if (result.reason !== 'no_eligible_moderator' || !allowAi) return null;
  const { canAiTakeOver } = await import('./ai-policy');
  const ai = await canAiTakeOver(brand === 'promptmaster' ? 'promptmaster' : 'cveeez');
  if (!ai.ok) return null;
  const assigned = await (async () => {
    const assignmentDb = db;
    const assignmentParams: import('@/lib/whatsapp/assign').AssignmentParams = { collection, conversationId, to: 'AI', reason: 'ai_takeover', name: 'AI Assistant', guard: c => !c.assignedModerator };
    return assignmentDb.runTransaction(async tx => {
      const assignmentRef = assignmentDb.collection(assignmentParams.collection).doc(assignmentParams.conversationId);
      const currentSnap = await tx.get(assignmentRef);
      const callerPatch: Record<string, unknown> = { updatedAt: Timestamp.now() };
      const { assignedModerator, assignedModeratorName, assignedToAi, assignmentLog, ...facts } = callerPatch;
      const result = await assignConversation(assignmentDb, { ...assignmentParams, transaction: tx });
      if (currentSnap.exists && result.changed) tx.update(assignmentRef, { ...facts, ...(result.changed ? result.ownershipFields : {}) });
      return result;
    });
  })();
  return assigned.changed ? { id: 'AI', name: 'AI Assistant', isAi: true } : null;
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
      console.log(`[distribution] ${line.id} ${gatewayLogRef(params.conversationId)} → ${assigned.name}`);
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
