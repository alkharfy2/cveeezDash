import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { orderPaymentReceipts } from '../money/server/order-receipts';
import { shadowReceipt } from '../money/server/receipt';
import type { Allocation } from '../money/ledger';

async function main() {
  const at = new Date('2026-10-09T00:00:00Z');
  const payment = { id: 'p', amount: 100, verified: true, method: 'bank' };
  const withdrawal = orderPaymentReceipts('o', [payment], [{ ...payment, verified: false }], 'admin', at);
  const removal = orderPaymentReceipts('o', [payment], [], 'admin', at);
  assert.equal(withdrawal.find(input => input.reversal)?.allocatedAmount, -100);
  assert.equal(removal.length, 1);
  assert.equal(removal[0].reversal, true);
  assert.equal(removal[0].allocatedAmount, -100);
  assert.deepEqual(orderPaymentReceipts('o', [payment], [payment], 'admin', at), []);
  assert.deepEqual(orderPaymentReceipts('o', [{ ...payment, verified: false }], [], 'admin', at), []);

  const docs = new Map<string, unknown>();
  let started = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  // Inject the database interface; no module-loader mocking or real Firestore.
  const db = { collection: (collection: string) => ({ doc: (id: string) => ({
    create: async (data: unknown) => {
      started++;
      await gate;
      const key = collection + '/' + id;
      if (docs.has(key)) throw { code: 6 };
      docs.set(key, data);
    },
  }) }) } as unknown as Firestore;
  const receipts = orderPaymentReceipts('o', [], [payment, { ...payment, id: 'p2' }], 'admin', at);
  const pending = Promise.allSettled(receipts.map(input => shadowReceipt(db, input)));
  await Promise.resolve();
  assert.equal(started, 6, 'all payment writes start before any settles');
  release();
  await pending;
  await Promise.allSettled(removal.map(input => shadowReceipt(db, input)));
  await Promise.allSettled(removal.map(input => shadowReceipt(db, input)));
  const allocations = [...docs.entries()].filter(([key]) => key.startsWith('money_allocations/')).map(([, data]) => data as Allocation);
  assert.equal(allocations.length, 3, 'retry deduplicates the reversal');
  assert.equal(allocations.reduce((sum, allocation) => sum + allocation.amount, 0), 100);
  const reversal = allocations.find(allocation => allocation.reversal)!;
  assert.equal(reversal.amount, -100);
  assert.deepEqual(reversal.target, { type: 'order', id: 'o' });
  assert.equal(reversal.allocatedBy, 'admin');
  console.log('✓ Order withdrawal/removal reversals, deduplication, concurrent shadow writes');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
