import { randomUUID } from 'node:crypto';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';

export async function seedPayment(db: Firestore, nowMs: number, extractedAmount: number) {
  const id = randomUUID();
  await db.doc(`sms_payments/${id}`).set({ extractedAmount, currency: 'EGP', receivedAt: Timestamp.fromMillis(nowMs),
    provider: 'vodafone', senderName: 'Synthetic', payerPhone: '201000000001', reference: id,
    isMatched: false, matchStatus: 'unmatched', matchedTaskId: null, voided: false });
  return id;
}
