import type { Firestore } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import { assignConversation } from '../whatsapp/assign';

export async function resetFunnelTestConversation(db: Firestore, conversationId: string, by: string) {
  return (async () => {
    const assignmentDb = db;
    const assignmentParams: import('@/lib/whatsapp/assign').AssignmentParams = { collection: 'whatsapp_conversations', conversationId, to: 'AI', name: 'AI (الفلو)', reason: 'test', by, guard: c => c.awaitingPaymentReview !== true && c.paymentConfirmed !== true && !(Array.isArray(c.tags) && c.tags.includes('purchased')) };
    return assignmentDb.runTransaction(async tx => {
      const assignmentRef = assignmentDb.collection(assignmentParams.collection).doc(assignmentParams.conversationId);
      const currentSnap = await tx.get(assignmentRef);
      const current = currentSnap.data();
      if (!currentSnap.exists) throw new Error('not_found');
      if (current?.awaitingPaymentReview === true || current?.paymentConfirmed === true
        || (Array.isArray(current?.tags) && current.tags.includes('purchased'))) throw new Error('payment_guard');
      const callerPatch: Record<string, unknown> = {
        // Clear test fields without deleting stored data.
        funnelState: null,
        escalated: false,
        escalationReason: null,
        escalationId: null,
        escalationNotifiedAt: null,
        awaitingPaymentReview: null,
        funnelCollected: null,
        funnelCollectedAt: null,
        funnelReadyForProduction: null,
        funnelCompleteness: null,
        bridgeCvDocId: null,
        bridgeMagicLink: null,
        previewSentAt: null,
        previewPriceEgp: null,
        // Hand the thread back to the AI and clear the human-silence guard, which
        // would otherwise mute the funnel for 12h on the tester's own replies.


        lastHumanReplyAt: null,
        needsCoverage: false,
        coverageSince: null,
        updatedAt: FieldValue.serverTimestamp(),
      };
      const { assignedModerator, assignedModeratorName, assignedToAi, assignmentLog, ...facts } = callerPatch;
      const result = await assignConversation(assignmentDb, { ...assignmentParams, transaction: tx });
      if (currentSnap.exists) tx.update(assignmentRef, { ...facts, ...(result.changed ? result.ownershipFields : {}) });
      return result;
    });
  })();
}
