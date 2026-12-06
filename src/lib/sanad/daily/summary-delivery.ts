import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { deliverKit } from '../alloc/ledger';
import type { Summary } from './types';
import { sanadLog } from '../redact';

export interface SummaryDeliveryEntry {
  index?: number;
  summaryId?: string; kitApplicationId?: string; convId?: string; document?: { fileId: string };
  kitDeliveryAtMs?: number; kitDeliveryPending?: boolean;
}
/** Caller has finished its reads. The durable pending marker and ack commit together. */
export async function recordSummaryDelivery(db: Firestore, tx: Transaction, entryId: string, entry: SummaryDeliveryEntry, atMs: number) {
  if (!entry.summaryId) {
    // DECISIONS #81: an immediately delivered kit has no summary; validate the ack against the
    // tailored record itself (only the entry carrying the kit's own PDF proves delivery).
    if (!entry.kitApplicationId || !entry.document?.fileId || entry.kitDeliveryAtMs !== undefined) return;
    const record = (await tx.get(db.doc(`sanad_tailored/${entry.kitApplicationId}`))).data() as
      { convId?: string; status?: string; cv?: { fileId?: string } } | undefined;
    if (!record || record.status !== 'ready' || (entry.convId && record.convId !== entry.convId)
      || record.cv?.fileId !== entry.document.fileId) return;
    tx.update(db.doc(`sanad_outbox/${entryId}`), { kitDeliveryPending: true, kitDeliveryAtMs: atMs });
    return;
  }
  const ref = db.doc(`sanad_summaries/${entry.summaryId}`);
  const summary = (await tx.get(ref)).data() as Summary | undefined;
  if (!summary || summary.status !== 'built' || summary.turnCommittedAtMs === undefined
    || (entry.convId && summary.convId !== entry.convId)) return;
  // An autopilot offer is in the first text entry. A kit/document ack cannot prove that offer arrived.
  const offerText = !summary.offers?.includes('autopilot') || (!entry.document && !entry.kitApplicationId && (entry.index ?? 0) === 0);
  if (summary.deliveredAtMs === undefined && offerText) tx.update(ref, { deliveredAtMs: atMs });
  if (entry.kitApplicationId && summary.kits.some(k => k.applicationId === entry.kitApplicationId && k.fileId === entry.document?.fileId)
    && entry.kitDeliveryAtMs === undefined) tx.update(db.doc(`sanad_outbox/${entryId}`),
    { kitDeliveryPending: true, kitDeliveryAtMs: atMs });
}
/** Separate transaction from the ack. Replaying after a crash uses the same deliveryRef and ack time. */
export async function applyKitDelivery(db: Firestore, entryId: string, deliver = deliverKit): Promise<void> {
  const ref = db.doc(`sanad_outbox/${entryId}`), entry = (await ref.get()).data() as SummaryDeliveryEntry | undefined;
  if (!entry?.kitDeliveryPending || !entry.kitApplicationId || entry.kitDeliveryAtMs === undefined) return;
  const result = await deliver(db, entry.kitApplicationId, { deliveryRef: entryId, atMs: entry.kitDeliveryAtMs });
  if (result.status === 'updated' || result.status === 'already' || result.status === 'refused' || result.status === 'stale') {
    await ref.update({ kitDeliveryPending: false, kitDeliveryResult: result.status,
      ...(result.status === 'refused' ? { kitDeliveryReason: result.reason } : {}) });
  }
}
export async function retryKitDeliveries(db: Firestore, opts: { withinBudget: () => boolean }) {
  const rows = await db.collection('sanad_outbox').where('kitDeliveryPending', '==', true).limit(200).get();
  for (const row of rows.docs) {
    if (!opts.withinBudget()) break;
    try { await applyKitDelivery(db, row.id); }
    catch { sanadLog.error('daily:kit', 'delivery pending', { entryId: row.id }); }
  }
}
