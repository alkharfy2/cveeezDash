import assert from 'node:assert/strict';
import { buildEvidenceId, buildMoneyEventId, safeId, buildAllocationId, createRefundEvent, validateAllocationSum, type MoneyEvent, type Allocation } from '../money/ledger';
import { createShadowWriter } from '../money/server/shadow';
import { compareTarget, cleanDays } from '../money/reconcile';
import { previousCairoDay } from '../money/server/reconcile';

async function main() {
  assert.equal(buildEvidenceId('sms', '123'), 'sms_123');
  assert.equal(buildEvidenceId('manual', 'task', 0), 'manual_task_0');
  for (const raw of ['a/b', 'ع'.repeat(1000), '..', '__reserved__']) {
    assert.match(safeId(raw), /^[a-f0-9]{64}$/);
    assert.equal(safeId(raw), safeId(raw));
  }
  const eventId = buildMoneyEventId('bank', 'account', 'EGP', 'ref', 'first');
  assert.equal(eventId, buildMoneyEventId('bank', 'account', 'EGP', 'ref', 'second'));
  assert.notEqual(eventId, buildMoneyEventId('bank', 'other', 'EGP', 'ref', 'first'));
  assert.notEqual(buildMoneyEventId('manual', '', 'EGP', null, 'a'), buildMoneyEventId('manual', '', 'EGP', null, 'b'));
  const event: MoneyEvent = { id: eventId, evidenceId: 'first', provider: 'bank', amount: 100, currency: 'EGP', reference: 'ref', recordedAt: new Date() };
  const a: Allocation = { eventId, target: { type: 'task', id: 't' }, amount: 100, allocatedAt: new Date(), allocatedBy: 'token-user' };
  assert.ok(validateAllocationSum(100, [a]));
  assert.ok(!validateAllocationSum(99, [a]));
  assert.ok(!validateAllocationSum(100, [a, { ...a, amount: -1 }]));
  assert.ok(!validateAllocationSum(NaN, []));
  assert.equal(buildAllocationId(a), buildAllocationId({ ...a, allocatedAt: new Date(0) }));
  assert.notEqual(buildAllocationId(a), buildAllocationId({ ...a, reversal: true, amount: -100 }));
  const refund = createRefundEvent(event, 25);
  assert.equal(refund.amount, -25);
  assert.equal(refund.originalEventId, event.id);
  assert.equal(event.amount, 100);
  assert.throws(() => createRefundEvent(event, 101));
  const docs = new Map<string, unknown>();
  let failures = 0;
  const writer = createShadowWriter({ create: async (col, id, data) => { const key = col + '/' + id; if (docs.has(key)) throw { code: 6 }; docs.set(key, data); }, health: async () => { failures++; }, warn: () => {} });
  const evidence = { id: 'first', provider: event.provider, rawAmount: 100, currency: 'EGP', reference: 'ref', recordedAt: event.recordedAt, payload: null };
  await writer.recordEvidence(evidence); await writer.recordEvidence(evidence);
  assert.equal(await writer.recordMoneyEvent(event), 'created');
  assert.equal(await writer.recordMoneyEvent(event), 'exists');
  await writer.recordAllocation(a); await writer.recordAllocation(a);
  assert.equal(docs.size, 3); assert.equal(failures, 0);
  const broken = createShadowWriter({ create: () => { throw new Error('ledger down'); }, health: async () => { failures++; }, warn: () => {} });
  await assert.doesNotReject(() => broken.recordEvidence(evidence));
  assert.equal(await broken.recordMoneyEvent(event), 'error');
  await assert.doesNotReject(() => broken.recordAllocation(a));
  assert.equal(failures, 3);
  const slow = createShadowWriter({ create: () => new Promise(() => {}), health: async () => {}, warn: () => {}, timeoutMs: 5 });
  assert.equal(await slow.recordMoneyEvent(event), 'error');
  assert.equal(compareTarget('task', 't', 100, 100), null);
  assert.equal(compareTarget('task', 't', 100, 0)?.likelyCause, 'client_write_not_hooked');
  assert.equal(compareTarget('order', 'o', 100, 80)?.diff, 20);
  assert.equal(cleanDays([{ date: '2026-10-08', mismatches: [], touched: 1 }, { date: '2026-10-06', mismatches: [], touched: 0 }]), 1);
  assert.equal(previousCairoDay(Date.parse('2026-10-08T23:10:00Z')), '2026-10-08');
  console.log('✓ Ledger IDs, deduplication, refunds, boundaries, timeout, failure isolation, reconciliation');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
