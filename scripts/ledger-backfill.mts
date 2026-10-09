// Read-only by default. Never run concurrently with live payment writers.
import * as adminNs from '../src/lib/firebase-admin';
import * as receiptNs from '../src/lib/money/server/receipt';
import * as reconcileNs from '../src/lib/money/server/reconcile';
import * as ledgerNs from '../src/lib/money/ledger';
import { readFileSync } from 'node:fs';
import { cert, initializeApp, getApps } from 'firebase-admin/app';
// Local runs: initialise from the service-account file before src/ helpers read env vars.
if (!getApps().length) {
  initializeApp({ credential: cert(JSON.parse(readFileSync('migration-data/new-service-account.json', 'utf8'))) });
}
// tsx loads src/ as CommonJS: take the exports from the default object (named ESM imports fail).
const cjs = <T>(ns: T): T => ((ns as { default?: T }).default ?? ns);
const { getAdminDb } = cjs(adminNs);
const { shadowReceipt } = cjs(receiptNs);
const { scanQuery, ledgerEpoch } = cjs(reconcileNs);
const { buildEvidenceId, buildMoneyEventId, providerOf } = cjs(ledgerNs);

const apply = process.argv.includes('--apply');
if (process.argv.includes('--dry-run') && apply) throw new Error('Choose --dry-run or --apply');
const db = getAdminDb();
const stats = { tasks: 0, sms_payments: 0, payment_verifications: 0, orders: 0 };
const at = (value: any): Date => value?.toDate?.() || new Date();
async function emit(input: Parameters<typeof shadowReceipt>[1]) {
  // Build the same deterministic IDs even on a dry run.
  const id = buildEvidenceId(input.source, input.sourceId);
  buildMoneyEventId(input.provider || providerOf(input.method), input.account || 'default', input.currency || 'EGP', input.reference || null, id);
  if (apply) await shadowReceipt(db, input);
}
for (const collection of ['sms_payments', 'payment_verifications'] as const) {
  await scanQuery(db.collection(collection).where(collection === 'sms_payments' ? 'receivedAt' : 'createdAt', '>=', ledgerEpoch).orderBy(collection === 'sms_payments' ? 'receivedAt' : 'createdAt'), async doc => {
    stats[collection]++;
    const d = doc.data();
    const kashier = doc.id.startsWith('kashier_');
    const amount = Number(d.extractedAmount) || 0;
    if (amount <= 0 || d.voided || (kashier && d.signatureVerified === false)) return;
    await emit({ source: collection === 'payment_verifications' ? 'ocr' : kashier ? 'kashier' : 'sms', sourceId: collection === 'payment_verifications' ? d.messageId || doc.id : kashier ? doc.id.slice(8) : doc.id, amount, actor: 'system:backfill', provider: collection === 'sms_payments' ? kashier ? 'kashier' : 'vodafone' : providerOf(d.paymentMethod), currency: d.currency || 'EGP', reference: d.reference || d.transactionId || null, at: at(d.receivedAt || d.createdAt), payload: d });
  });
}
// Legacy tasks do not retain every historical payment. Add one deterministic opening
// balance for the uncovered cumulative total, rather than inventing receipt allocations.
// A completed opening balance is immutable; reruns do not adjust it or duplicate it.
const seen = new Set<string>();
for (const field of ['createdAt', 'updatedAt']) await scanQuery(db.collection('tasks').where(field, '>=', ledgerEpoch).orderBy(field), async doc => {
  if (seen.has(doc.id)) return;
  seen.add(doc.id); stats.tasks++;
  const d = doc.data();
  const evidenceId = buildEvidenceId('backfill_task', doc.id);
  const prior = (await db.collection('payment_evidence').doc(evidenceId).get()).data();
  if (prior) {
    await emit({ source: 'backfill_task', sourceId: doc.id, amount: prior.rawAmount, target: { type: 'task', id: doc.id }, actor: 'system:backfill', provider: 'system', at: at(prior.recordedAt), payload: prior.payload });
    return;
  }
  let covered = 0;
  await scanQuery(db.collection('money_allocations').where('target.type', '==', 'task').where('target.id', '==', doc.id).where('allocatedAt', '>=', ledgerEpoch).orderBy('allocatedAt'), a => { covered += Number(a.data().amount) || 0; });
  const amount = Math.round(((Number(d.financialPaid) || 0) - covered) * 100) / 100;
  if (amount > 0) await emit({ source: 'backfill_task', sourceId: doc.id, amount, target: { type: 'task', id: doc.id }, actor: 'system:backfill', provider: 'system', at: at(d.updatedAt || d.createdAt), payload: { openingBalance: true, covered } });
});
const ordersSeen = new Set<string>();
for (const field of ['createdAt', 'updatedAt']) await scanQuery(db.collection('orders').where(field, '>=', ledgerEpoch).orderBy(field), async doc => {
  if (ordersSeen.has(doc.id)) return;
  ordersSeen.add(doc.id); stats.orders++;
  for (const payment of doc.data().payments || []) {
    await emit({ source: 'order', sourceId: doc.id + '_' + payment.id, amount: Number(payment.amount), allocatedAmount: payment.verified ? Number(payment.amount) : 0, target: { type: 'order', id: doc.id }, actor: 'system:backfill', method: payment.method, at: new Date(Math.max(at(payment.at).getTime(), ledgerEpoch.toMillis())), payload: { method: payment.method } });
  }
});
console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', scanned: stats }));
