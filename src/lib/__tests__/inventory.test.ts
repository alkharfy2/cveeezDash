import assert from 'node:assert/strict';
import { Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { applyStockDelta, inventoryId, stockLines, stockAction, receiveStock, takeStock, restoreStock, nextExpiry, type Batch } from '../orders/inventory';
import { orderStock } from '../orders/server/inventory-store';
assert.equal(applyStockDelta(5, -5), 0);
assert.equal(applyStockDelta(0, 3), 3);
assert.equal(applyStockDelta(2, -0.75), 1.25, 'kilos');
assert.equal(applyStockDelta(0.1, 0.2), 0.3, 'no float drift');
assert.throws(() => applyStockDelta(1, -2), /رصيد المخزون لا يكفي/);
assert.throws(() => applyStockDelta(1, NaN));
assert.notEqual(inventoryId('a', 'b__c', { color: 'd' }), inventoryId('a', 'b', { c: '__d' }));
assert.equal(inventoryId('a', 'b', { size: 'M', color: 'أحمر' }), inventoryId('a', 'b', { color: 'أحمر', size: 'M' }));
assert.ok(inventoryId('brand-x', 'x'.repeat(20), Object.fromEntries(['a', 'b', 'c', 'd'].map(k => [k.repeat(40), 'ع'.repeat(40)]))).length < 1500, 'longest variant fits a doc id');
assert.equal(stockAction('cancelled', true, true), null);
assert.equal(stockAction('returned', false, false), null);
assert.deepEqual(stockLines([{ catalogItemId: 'a', qty: 2 }, { catalogItemId: 'a', qty: 3 }, { qty: 7 }]), [{ itemId: 'a', variant: {}, qty: 5 }]);
assert.deepEqual(stockLines([{ catalogItemId: 'a', color: 'أحمر', qty: 1 }, { catalogItemId: 'a', variant: { color: 'أحمر' }, qty: 1.5 }]), [{ itemId: 'a', variant: { color: 'أحمر' }, qty: 2.5 }], 'legacy colour = same variant');

// Batches: earliest expiry first; unbatched (pre-template) stock counts as oldest.
let n = 0;
const id = () => 'b' + ++n;
let batches: Batch[] = [];
batches = receiveStock(batches, 10, { exp: '2026-12-15' }, '2026-12-15', 1, id);
batches = receiveStock(batches, 5, { exp: '2026-12-01' }, '2026-12-01', 2, id);
batches = receiveStock(batches, 2, { exp: '2026-12-01' }, '2026-12-01', 3, id);
assert.equal(batches.length, 2, 'same batch values top up');
assert.equal(receiveStock(batches, 4, {}, undefined, 4, id), batches, 'no values = unbatched');
assert.equal(nextExpiry(batches), '2026-12-01');
// total 20 = 17 batched + 3 unbatched
let take = takeStock(20, batches, 5);
assert.deepEqual(take.taken.map(t => [t.id, t.qty]), [['b2', 5]], 'expiry first');
take = takeStock(20, batches, 9);
assert.deepEqual(take.taken.map(t => [t.id, t.qty]), [['b2', 7], ['b1', 2]]);
assert.deepEqual(take.batches.map(b => [b.id, b.qty]), [['b1', 8]], 'emptied batch removed');
assert.equal(nextExpiry(take.batches), '2026-12-15');
const all = takeStock(20, batches, 20);
assert.deepEqual(all.taken.map(t => [t.id, t.qty]), [['b2', 7], ['b1', 10], ['', 3]], 'unbatched has no expiry: last by expiry');
assert.throws(() => takeStock(20, batches, 20.5), /لا يكفي/);
assert.deepEqual(takeStock(20, batches, 3, 'b1').taken.map(t => [t.id, t.qty]), [['b1', 3]], 'chosen batch');
assert.throws(() => takeStock(20, batches, 8, 'b2'), /الدفعة/);
// Restore puts back exactly what was taken, even into a batch that was emptied meanwhile.
const restored = restoreStock(take.batches, take.taken);
assert.deepEqual(restored.map(b => [b.id, b.qty]).sort(), [['b1', 10], ['b2', 7]]);
assert.equal(restored.find(b => b.id === 'b2')?.expiry, '2026-12-01');

async function main() {
  const stored = new Map<string, any>();
  let autoId = 0;
  const db = { collection: (name: string) => ({ doc: (id?: string) => ({ path: name + '/' + (id || 'm' + ++autoId) }) }) } as unknown as Firestore;
  const dependencies = { db, at: Timestamp.fromMillis(123) };
  const op = { uid: 'seller', role: 'moderator', name: 'seller' };
  const key = 'inventory/' + inventoryId('makkah-store', 'a');
  const order: any = { brandId: 'makkah-store', kind: 'product', items: [{ catalogItemId: 'a', qty: 2 }, { catalogItemId: 'a', qty: 1 }] };
  async function run(to: string) {
    const pending: Array<[string, any]> = [];
    let writing = false;
    const tx = {
      get: async (ref: any) => { assert.equal(writing, false, 'reads precede writes'); return { data: () => stored.get(ref.path) }; },
      set: (ref: any, data: any) => { writing = true; pending.push([ref.path, { ...stored.get(ref.path), ...data }]); },
      create: (ref: any, data: any) => { writing = true; pending.push([ref.path, data]); }
    } as unknown as Transaction;
    const patch = await orderStock(tx, order, 'order1', to, op, dependencies);
    // The fixture commits status and stock together only when the callback succeeds.
    Object.assign(order, patch, { status: to });
    for (const [path, data] of pending) stored.set(path, data);
  }
  order.items.push({ catalogItemId: 'b', qty: 2 });
  const secondKey = 'inventory/' + inventoryId('makkah-store', 'b');
  stored.set(secondKey, { qty: 1 });
  stored.set(key, { qty: 5 });
  await assert.rejects(run('confirmed'), /رصيد المخزون لا يكفي/);
  assert.equal(stored.get(key).qty, 5, 'a later insufficient variant aborts every stock write');
  assert.equal(order.status, undefined);
  assert.equal([...stored.keys()].filter(k => k.startsWith('inventory_movements/')).length, 0);
  order.items.pop();
  stored.set(key, { qty: 2 });
  await assert.rejects(run('confirmed'), /رصيد المخزون لا يكفي/);
  assert.equal(stored.get(key).qty, 2);
  assert.equal(order.status, undefined);
  // 5 in stock: 2 unbatched + a batch of 3 expiring soon → the order of 3 takes the batch first.
  stored.set(key, { qty: 5, batches: [{ id: 'x', qty: 3, values: { exp: '2026-11-01' }, expiry: '2026-11-01', receivedMs: 9 }] });
  await run('confirmed');
  assert.equal(stored.get(key).qty, 2);
  assert.deepEqual(stored.get(key).batches, []);
  assert.equal(stored.get(key).nextExpiry, null);
  assert.equal(order.stockApplied, true);
  assert.deepEqual(order.stockLines[0].taken.map((t: Batch) => [t.id, t.qty]), [['x', 3]]);
  await run('confirmed');
  assert.equal(stored.get(key).qty, 2);
  await run('returned');
  assert.equal(stored.get(key).qty, 5);
  assert.deepEqual(stored.get(key).batches.map((b: Batch) => [b.id, b.qty]), [['x', 3]], 'return refills the same batch');
  assert.equal(stored.get(key).nextExpiry, '2026-11-01');
  await run('cancelled');
  assert.equal(stored.get(key).qty, 5);
  assert.equal([...stored.keys()].filter(k => k.startsWith('inventory_movements/')).length, 2);
  // An order confirmed before the template (colour/size lines, no `variant`) restores to the same row.
  const legacyKey = 'inventory/' + inventoryId('makkah-store', 'c', { color: 'أحمر' });
  stored.set(legacyKey, { qty: 0 });
  const legacy: any = { brandId: 'makkah-store', kind: 'product', status: 'confirmed', stockApplied: true, stockRestored: false, stockLines: [{ itemId: 'c', color: 'أحمر', size: '', qty: 2 }] };
  Object.assign(order, legacy);
  await run('cancelled');
  assert.equal(stored.get(legacyKey).qty, 2);
  console.log('✓ stock math (fractions), batches earliest-expiry-first, atomic failure and exactly-once restoration');
}
main().catch(e => { console.error(e); process.exitCode = 1; });
