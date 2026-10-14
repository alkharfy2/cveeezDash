import { OPERATOR_ROLES } from '../api-auth';
import { resolvedSchedule } from '../shift-overrides';
import { loadShiftOverrides } from '../shift-override-store';
import { Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { assignmentLogFields, type AssignmentReason } from './assignment-log';
import { isLocked } from './ownership';
import { canAccessBrand, ownsConversation } from './brand-access';
import { planPick, stateAfterPick, eligibleModerator, type DistributionState, type ModeratorSlot } from './distribution-pick';

export async function readAssignmentRoster(db: Firestore, brand: string, nowMs: number): Promise<ModeratorSlot[]> {
  const { getShiftConfig, getCurrentShiftSlot } = await import('../shift-service');
  const config = await getShiftConfig();
  const { day, shift, ymd } = getCurrentShiftSlot(config, new Date(nowMs));
  if (!shift) return [];
  const [users, presence] = await Promise.all([
    db.collection('users').where('isActive', '==', true).where('role', '==', 'moderator').get(),
    db.collection('moderator_presence').where('lastHeartbeatAt', '>', Timestamp.fromMillis(nowMs - 5 * 60_000)).get(),
  ]);
  const overrides = await loadShiftOverrides(ymd);
  const live = new Map(presence.docs.map(d => [d.id, d.data()]));
  return users.docs.flatMap(d => {
    const u = d.data();
    const uid = String(u.uid || d.id);
    const slot = eligibleModerator(uid, { ...u, shiftSchedule: resolvedSchedule(u.shiftSchedule, uid, ymd, overrides) }, live.get(uid), day, shift, undefined, nowMs);
    return slot ? [slot] : [];
  });
}

type Conversation = FirebaseFirestore.DocumentData;
export interface AssignmentParams {
  collection: string;
  conversationId: string;
  to: string | null;
  brand?: string;
  reason: string;
  by?: string | null;
  expectedOwner?: string | null;
  name?: string | null;
  guard?: (conversation: Conversation, tx: Transaction) => boolean | Promise<boolean>;
  /** Only the existing management transfer / inactive-owner sweep may move a buyer lock. */
  transferLock?: boolean;
  roster?: readonly ModeratorSlot[];
  transaction?: Transaction;
  /** Creates only ownership; the caller creates its own facts in the same transaction. */
  createIfMissing?: boolean;
}

export interface AssignmentResult {
  changed: boolean;
  reason: string;
  assignedTo?: string;
  assignedName?: string;
  ownershipFields?: Conversation;
}

/** With a caller transaction, plan ownership only; the caller merges its single write. */
export async function assignConversation(db: Firestore, params: AssignmentParams): Promise<AssignmentResult> {
  if (params.to === 'AUTO' && !params.brand) throw new Error('AUTO requires a brand');
  const nowMs = Date.now();
  const roster = params.to === 'AUTO' ? params.roster ?? await readAssignmentRoster(db, params.brand!, nowMs) : [];
  const run = async (tx: Transaction) => {
    const ref = db.collection(params.collection).doc(params.conversationId);
    const snap = await tx.get(ref);
    if (!snap.exists && !params.createIfMissing) return { changed: false, reason: 'not_found' };
    if (snap.exists && params.createIfMissing) return { changed: false, reason: 'already_exists' };
    const c = snap.data() || {};
    if (params.expectedOwner !== undefined
      && (params.expectedOwner === null ? c.assignedModerator || null : c.assignedModerator) !== params.expectedOwner) {
      return { changed: false, reason: 'owner_changed' };
    }
    if (params.guard && !(await params.guard(c, tx))) return { changed: false, reason: 'precondition_failed' };
    let target = params.to;
    let name = params.name;
    const transferLock = params.transferLock && (params.reason === 'manual' || params.reason === 'orphan');
    if (isLocked(c) && !transferLock) {
      if (target !== 'AUTO' && target !== c.ownerModerator) return { changed: false, reason: 'locked' };
      if (target === 'AUTO') return { changed: false, reason: 'locked_owner', assignedTo: String(c.ownerModerator), assignedName: String(c.ownerModeratorName || c.assignedModeratorName || c.ownerModerator) };
      target = c.ownerModerator;
      name = c.ownerModeratorName || c.assignedModeratorName;
    }
    const brand = String(c.brandId || c.brand || (c.channelId === 'promptmaster' ? 'promptmaster' : undefined) || (params.collection === 'sales_whatsapp_conversations' ? 'promptmaster' : params.brand || 'cveeez'));
    let distribution: DistributionState | undefined;
    const stateRef = db.collection('distribution_state').doc(brand);
    if (target === 'AUTO') {
      const registryBrand = await tx.get(db.collection('gateway_brands').doc(brand));
      if (registryBrand.data()?.status === 'stopped') return { changed: false, reason: 'brand_stopped' };
      const policy = registryBrand.data()?.whoReplies;
      const state = (await tx.get(stateRef)).data() || {};
      const plan = planPick(roster.filter(u => canAccessBrand(u, brand) && (!Array.isArray(policy) || policy.includes(u.uid))), state, brand);
      if (!plan.chosen) return { changed: false, reason: 'no_eligible_moderator' };
      distribution = stateAfterPick(state, plan.chosen.uid, plan.rotation, nowMs);
      target = plan.chosen.uid;
      name = plan.chosen.name;
    } else if (target && target !== 'AI' && params.to !== 'AUTO') {
      const user = await tx.get(db.collection('users').doc(target));
      // Re-assigning a conversation to the person who already owns it (e.g. the buyer lock after
      // their own sale) is not new distribution — they keep their customers in a brand taken
      // away from them (canAccessConversationBrand). Anyone else must be allowed on the brand.
      if (!user.exists || (!canAccessBrand(user.data(), brand) && !ownsConversation(target, c))) return { changed: false, reason: 'brand_access_denied' };
      if (user.data()?.isActive === false || !OPERATOR_ROLES.includes(user.data()?.role)) {
        if (params.reason === 'manual') throw new RangeError('التعيين متاح لموظف نشط له دور في الإنبوكس فقط');
        return { changed: false, reason: 'target_ineligible' };
      }
      if (name === undefined) name = user.data()?.name ?? target;
    }
    const patch = {
      assignedModerator: target,
      assignedModeratorName: name ?? (target === 'AI' ? 'AI' : null),
      assignedToAi: target === 'AI',
      ...assignmentLogFields(target, params.reason as AssignmentReason, params.by),
    };
    if (!params.transaction) {
      if (!snap.exists) tx.set(ref, patch, { merge: true });
      else tx.update(ref, patch);
    }
    if (distribution && target) tx.set(stateRef, { ...distribution, updatedAt: Timestamp.now() });
    return { changed: true, reason: params.reason, ownershipFields: patch, ...(target ? { assignedTo: target, assignedName: name || target } : {}) };
  };
  return params.transaction ? run(params.transaction) : db.runTransaction(run);
}
