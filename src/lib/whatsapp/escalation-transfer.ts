import type { DocumentReference, Firestore } from 'firebase-admin/firestore';
import { assignConversation } from './assign';
import { isLocked } from './ownership';

export async function moveIfStillWaiting(
  ref: DocumentReference,
  expectedOwner: string | null,
  fields: Record<string, unknown>,
  db: Firestore,
): Promise<boolean> {
  const result = await (async () => {
    const assignmentDb = db;
    const assignmentParams: import('@/lib/whatsapp/assign').AssignmentParams = { collection: ref.parent.id, conversationId: ref.id, to: fields.assignedModerator as string, name: fields.assignedModeratorName as string, reason: 'escalation', expectedOwner, guard: c => c.lastMessageDirection === 'inbound' && !c.firstModeratorReplyAt && !c.lastHumanReplyAt && !isLocked(c) };
    return assignmentDb.runTransaction(async tx => {
      const assignmentRef = assignmentDb.collection(assignmentParams.collection).doc(assignmentParams.conversationId);
      const currentSnap = await tx.get(assignmentRef);
      const callerPatch: Record<string, unknown> = fields;
      const { assignedModerator, assignedModeratorName, assignedToAi, assignmentLog, ...facts } = callerPatch;
      const result = await assignConversation(assignmentDb, { ...assignmentParams, transaction: tx });
      if (currentSnap.exists && result.changed) tx.update(assignmentRef, { ...facts, ...(result.changed ? result.ownershipFields : {}) });
      return result;
    });
  })();
  return result.changed;
}

