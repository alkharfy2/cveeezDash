import type { Firestore } from 'firebase-admin/firestore';
import { buildEvidenceId, buildMoneyEventId } from '../ledger';
import { shadowForDb } from './shadow';
import { ledgerEpoch } from './reconcile';

export async function reverseTaskPayment(db: Firestore, paymentId: string, taskId: string, actor: string): Promise<void> {
  // Reading shadow evidence cannot interfere with the legacy unlink.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([Promise.resolve().then(async () => {
      const source = paymentId.startsWith('kashier_') ? 'kashier' : 'sms';
      const id = buildEvidenceId(source, source === 'kashier' ? paymentId.slice(8) : paymentId);
      const evidence = (await db.collection('payment_evidence').doc(id).get()).data();
      if (!evidence) return;
      const eventId = buildMoneyEventId(evidence.provider, 'default', evidence.currency, evidence.reference, id);
      const rows = await db.collection('money_allocations').where('target.type', '==', 'task').where('target.id', '==', taskId).where('allocatedAt', '>=', ledgerEpoch).get();
      const writer = shadowForDb(() => db);
      await Promise.all(rows.docs.filter(d => d.data().eventId === eventId && d.data().amount > 0).map(d => writer.recordAllocation({ eventId, target: { type: 'task', id: taskId }, amount: -d.data().amount, allocatedAt: new Date(), allocatedBy: actor, reversal: true, operationId: 'reverse_' + d.id })));
    }), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Unlink shadow timeout')), 1500); })]);
  } catch (error) {
    shadowForDb(() => db).reportFailure(error);
  } finally { if (timer) clearTimeout(timer); }
}
