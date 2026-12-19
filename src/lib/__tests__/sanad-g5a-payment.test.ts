import './sanad-test-guard';
import assert from 'node:assert/strict';
import { availablePayments } from '../sanad/plans/payment';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { SupplyMemory } from './sanad-supply-memory';
import { seedPayment } from './sanad-payment-fixture';
import { conversationIdFor } from '../sanad/funnel/ids';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { activateSanad, activationIdFor, resumeActivation, reviewActivation, type ActivationRequest } from '../sanad/plans/activate';

const nowMs = 1_800_000_000_000, hour = 3600_000;
const env = { NODE_ENV: 'test', SANAD_ID_PEPPER: 'synthetic-g5a-pepper-'.repeat(3), SANAD_GATEWAY_SESSIONS: 'synthetic' };
const by = { uid: 'reviewer', name: null, role: 'admin' };
async function fixture() {
  const store = new SupplyMemory(), db = store.db;
  const deps = { db, env, runtime: { enabled: false, killed: false, dryRun: false }, blobStore: memoryBlobStore() };
  const paymentId = await seedPayment(db, nowMs, 990), path = `sms_payments/${paymentId}`;
  function request(id: string): ActivationRequest {
    store.seed(`gateway_conversations/${id}`, { channelNumberId: 'synthetic', clientLid: '700001@lid',
      clientName: 'Synthetic', sanad: { owner: 'human', seq: 1 } });
    return { transport: 'gateway', convId: conversationIdFor('gateway', id, env), activationKey: 'synthetic-key',
      gateway: { conversationId: id, chatKey: id, session: 'synthetic', numberKey: 'gw-lid:700001' },
      planId: 'sanad_eng_30d', paymentId, paymentMethod: 'instapay', by: { uid: 'seller', name: null }, test: false, nowMs };
  }
  const req = request('synthetic-one'), id = activationIdFor(req.convId, req.activationKey);
  const receipt = () => store.docs.get(path)!;
  const activation = () => store.docs.get(`sanad_activations/${id}`);
  return { store, deps, req, id, request, receipt, activation };
}

async function candidates() {
  // The first page contains only other products, then two invalid receipts and 31 eligible ones.
  const docs = Array.from({ length: 93 }, (_, i) => ({ id: `kashier_${i}`, data: () => ({
    extractedAmount: i < 60 ? 250 : '990', currency: i === 60 ? 'USD' : 'egp', voided: i === 61,
    receivedAt: Timestamp.fromMillis(nowMs - i), provider: 'kashier', senderName: 'Synthetic',
    payerPhone: '+20 100 000 1234', reference: 'ref', message: 'private',
  }) }));
  let offset = 0, limit = 0;
  const query = {
    where(key: string, op: string, value: unknown) {
      if (key === 'isMatched') assert.deepEqual([op, value], ['==', false]);
      else assert.deepEqual([key, op, value], ['receivedAt', '>=', Timestamp.fromMillis(nowMs - 72 * hour)]);
      return query;
    },
    orderBy(key: string, direction: string) { assert.deepEqual([key, direction], ['receivedAt', 'desc']); return query; },
    select: () => query,
    startAfter(doc: typeof docs[number]) { offset = docs.indexOf(doc) + 1; assert.equal(offset, 60); return query; },
    limit(n: number) { limit = n; return query; },
    async get() {
      const page = docs.slice(offset, offset + limit);
      return { size: page.length, docs: page };
    },
  };
  const payments = await availablePayments({ collection: () => query } as unknown as Firestore, new Set([990]), nowMs);
  assert.equal(payments.length, 30);
  assert.deepEqual(payments[0], { id: 'kashier_62', amountEgp: 990, provider: 'kashier', receivedAtMs: nowMs - 62,
    senderName: 'Synthetic', payerPhoneLast4: '1234', reference: 'ref' });
  assert.equal(payments.at(-1)?.id, 'kashier_91');
}

async function main() {
  await candidates();
  const { store, deps, req, id, request, receipt, activation } = await fixture();
  for (const paymentId of [null, '', 'a/b', 'x'.repeat(201), 'missing']) {
    assert.deepEqual(await activateSanad(deps, { ...req, paymentId }),
      { status: 'refused', reason: paymentId === 'missing' ? 'payment_not_found' : 'payment_required' });
  }
  const original = { ...receipt() };
  for (const [patch, reason] of [
    [{ voided: true }, 'payment_voided'], [{ isMatched: true, matchedTaskId: 'task' }, 'payment_already_linked'],
    [{ extractedAmount: 990.01 }, 'payment_amount_mismatch'], [{ currency: 'USD' }, 'payment_amount_mismatch'],
    [{ receivedAt: null }, 'payment_too_old'], [{ receivedAt: Timestamp.fromMillis(nowMs - 72 * hour - 1) }, 'payment_too_old'],
  ] as const) {
    Object.assign(receipt(), original, patch);
    assert.deepEqual(await activateSanad(deps, req), { status: 'refused', reason });
    assert.equal(activation(), undefined);
    assert(!store.docs.has(`sanad_subscriptions/${req.convId}`));
  }
  Object.assign(receipt(), original, { receivedAt: Timestamp.fromMillis(nowMs - 72 * hour), currency: 'ج.م' });
  const before = { ...receipt() };
  const waiting = { status: 'awaiting_approval', activationId: id };
  assert.deepEqual(await activateSanad(deps, req), waiting);
  assert.equal(activation()?.paymentId, req.paymentId);
  const bound = { ...before, isMatched: true, matchStatus: 'matched', matchedTaskId: `sanad_${id}`,
    matchedSanadActivationId: id, matchedAt: Timestamp.fromMillis(nowMs), matchedClientName: 'Synthetic',
    matchedBy: 'seller', matchedFromScreenshot: false };
  assert.deepEqual(receipt(), bound);
  assert.deepEqual(await activateSanad(deps, { ...req, paymentId: 'missing' }), waiting);
  assert.deepEqual(await activateSanad(deps, request('synthetic-two')), { status: 'refused', reason: 'payment_already_linked' });
  assert.deepEqual(receipt(), bound);
  receipt().matchedTaskId = 'task';
  assert.deepEqual(await reviewActivation(deps, id, { decision: 'approve', by, nowMs }), { status: 'refused', reason: 'payment_unlinked' });
  assert.equal(activation()?.status, 'awaiting_approval');

  for (const end of ['reject', 'lapse', 'abandon']) for (const moved of [false, true]) {
    const f = await fixture();
    const abandoned = end === 'abandon';
    const result = await activateSanad(f.deps, { ...f.req, isAdmin: abandoned });
    // No sale adapter, so an admin reservation waits for recovery.
    if (abandoned) assert.deepEqual(result, { status: 'refused', reason: 'sale_failed', detail: 'sale_adapter_missing' });
    else assert.equal(result.status, 'awaiting_approval');
    if (moved) f.receipt().matchedTaskId = 'another-task';
    const prior = { ...f.receipt() };
    if (end === 'reject') await reviewActivation(f.deps, f.id, { decision: 'reject', by, nowMs });
    else await resumeActivation(f.deps, f.id, { nowMs: nowMs + (abandoned ? 2 : 24) * hour });
    assert.equal(f.activation()?.status, 'abandoned');
    assert.deepEqual(f.receipt(), moved ? prior : { ...prior, isMatched: false, matchStatus: 'unmatched',
      matchedTaskId: null, matchedSanadActivationId: null, matchedAt: null, matchedClientName: null, matchedBy: null });
  }
  const test = await fixture();
  const snapshot = test.store.snapshot.bind(test.store);
  test.store.snapshot = path => {
    assert(!path.startsWith('sms_payments/'), 'test activation read a receipt');
    return snapshot(path);
  };
  const untouched = { ...test.receipt() };
  assert.equal((await activateSanad(test.deps, { ...test.req, test: true })).status, 'pending');
  assert.equal(test.activation()?.paymentId, null);
  assert.deepEqual(test.receipt(), untouched);
  console.log('PASS Sanad payment validation, ownership, release and test isolation');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
