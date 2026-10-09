import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { assignConversation } from './assign';

/** Persist the customer's request even when buyer ownership cannot be released. */
export async function escalateAiConversation(
  db: Firestore,
  conversationId: string,
  deps: { assignConversation: typeof assignConversation } = { assignConversation },
) {
  return db.runTransaction(async tx => {
    const result = await deps.assignConversation(db, {
      collection: 'whatsapp_conversations', conversationId, to: null,
      reason: 'unassign', transaction: tx,
    });
    tx.update(db.collection('whatsapp_conversations').doc(conversationId), {
      ...(result.changed ? result.ownershipFields : {}),
      needsCoverage: true,
      coverageSince: Timestamp.now(),
      escalated: true,
      escalationReason: 'customer_request',
      escalatedAt: Timestamp.now(),
    });
    return result;
  });
}
