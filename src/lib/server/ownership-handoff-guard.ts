import { assignConversation } from '../whatsapp/assign';
import { assignmentLogFields } from '@/lib/whatsapp/assignment-log';
import { getLastSeenMs, isLiveOnline } from '../moderator-presence-utils';
import { isLocked, isReleasable, BUYER_COVERAGE_GRACE_MS, type OwnableConversation } from '../whatsapp/ownership';
import { deriveStage, type StageableConversation } from '../whatsapp/pipeline-stage';
import { Timestamp, type DocumentReference, type Firestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore';

type Stamp = { toMillis?: () => number; seconds?: number } | null;
export interface HandoffCandidate extends OwnableConversation, StageableConversation {
  unreadCount?: number;
  lastMessageAt?: Stamp;
  lastMessageDirection?: string;
  lastHumanReplyAt?: Stamp;
  coverageSince?: Stamp;
  needsCoverage?: boolean;
}
const millis = (stamp?: Stamp) => stamp?.toMillis?.() ?? 0;
export const RECENT_REPLY_GRACE_MS = 15 * 60_000;

/** Recheck the live document INSIDE the write transaction, never the query snapshot. */
export function canAutomaticallyTransfer(
  current: HandoffCandidate, expectedOwner: string, presence: Parameters<typeof isLiveOnline>[0], now: number,
): boolean {
  if (current.assignedModerator !== expectedOwner || isLocked(current) || deriveStage(current, now) === 'sold') return false;
  if (!(Number(current.unreadCount) > 0) || millis(current.lastMessageAt) < now - 24 * 60 * 60_000) return false;
  if (current.lastMessageDirection !== 'inbound') return false;
  const lastReply = millis(current.lastHumanReplyAt);
  if (lastReply > 0 && now - lastReply < RECENT_REPLY_GRACE_MS) return false;
  return !isLiveOnline(presence, now) && isReleasable(current, getLastSeenMs(presence), now);
}

export function needsBuyerCoverage(current: HandoffCandidate, now: number): boolean {
  const waiting = millis(current.coverageSince);
  return isLocked(current) && Number(current.unreadCount) > 0
    && millis(current.lastMessageAt) >= now - 24 * 60 * 60_000
    && current.lastMessageDirection === 'inbound' && waiting > 0
    && now - waiting >= BUYER_COVERAGE_GRACE_MS && current.needsCoverage !== true;
}

/** A heartbeat after the query must win over an obsolete sweep snapshot. */
export function isPresencePreconditionFailure(error: unknown): boolean {
  const code = (error as { code?: number | string } | null)?.code;
  return code === 9 || code === 'failed-precondition' || code === 'FAILED_PRECONDITION';
}

export async function markPresenceIfUnchanged(document: QueryDocumentSnapshot, status: 'offline' | 'away'): Promise<'updated' | 'changed'> {
  try {
    await document.ref.update({ status, ...(status === 'offline' ? { tabVisible: false } : {}), updatedAt: Timestamp.now() },
      { lastUpdateTime: document.updateTime });
    return 'updated';
  } catch (error) {
    if (isPresencePreconditionFailure(error)) return 'changed';
    throw error;
  }
}

export async function transferIfStillReleasable(
  db: Firestore, reference: DocumentReference, owner: string, next: { id: string; name: string }, now = Date.now,
): Promise<boolean> {
  const [collection, conversationId] = reference.path.split('/');
  const result = await (async () => {
    const assignmentDb = db;
    const assignmentParams: import('@/lib/whatsapp/assign').AssignmentParams = {
      collection, conversationId, to: next.id, name: next.name, reason: 'handoff', expectedOwner: owner, guard: async (conversation, tx) => {
        const presence = await tx.get(db.collection('moderator_presence').doc(owner));
        return canAutomaticallyTransfer(conversation as HandoffCandidate, owner, presence.data(), now());
      }
    };
    return assignmentDb.runTransaction(async tx => {
      const assignmentRef = assignmentDb.collection(assignmentParams.collection).doc(assignmentParams.conversationId);
      const currentSnap = await tx.get(assignmentRef);
      const current = currentSnap.data() || {};
      const callerPatch: Record<string, unknown> = ((conversation: FirebaseFirestore.DocumentData) => ({
        needsCoverage: false, coverageSince: null,
        transferredFrom: owner, transferredFromName: conversation.assignedModeratorName || null,
        transferredAt: Timestamp.now(), transferReason: 'owner_offline',
        coveredBy: [owner], updatedAt: Timestamp.now(),
      }))(current);
      const { assignedModerator, assignedModeratorName, assignedToAi, assignmentLog, ...facts } = callerPatch;
      const result = await assignConversation(assignmentDb, { ...assignmentParams, transaction: tx });
      if (currentSnap.exists && result.changed) tx.update(assignmentRef, { ...facts, ...(result.changed ? result.ownershipFields : {}) });
      return result;
    });
  })();
  return result.changed;
}
