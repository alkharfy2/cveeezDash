import assert from 'node:assert/strict';
import { Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { orderStock } from '../orders/server/inventory-store';
import { brandTracksStock, normalizeBrand } from '../brands/registry';
import { brandIdSchema } from '../brands/mutations';

async function main() {
  assert.equal(brandTracksStock(normalizeBrand('shop', { kind: 'product' })), true);
  assert.equal(brandTracksStock(normalizeBrand('shop', { kind: 'product', hasInventory: false })), false);
  assert.equal(brandTracksStock(normalizeBrand('service', { kind: 'service', hasInventory: true })), false);
  assert.equal(brandIdSchema.safeParse('new').success, false);
  const op = { uid: 'seller', role: 'moderator', name: 'seller' };
  const order = { brandId: 'shop', kind: 'product', items: [{ catalogItemId: 'item', qty: 2 }] };
  let reads = 0;
  const writes: { path: string; data: Record<string, unknown> }[] = [];
  const db = { collection: (name: string) => ({ doc: (id = 'movement') => ({ path: name + '/' + id }) }) } as unknown as Firestore;
  const tx = {
    get: async () => { reads++; return { data: () => ({ qty: 5, batches: [] }) }; },
    set: (ref: { path: string }, data: Record<string, unknown>) => { writes.push({ path: ref.path, data }); },
    create: (ref: { path: string }, data: Record<string, unknown>) => { writes.push({ path: ref.path, data }); },
  } as unknown as Transaction;
  const dependencies = { db, at: Timestamp.fromMillis(123) };
  for (const to of ['confirmed', 'cancelled', 'returned']) {
    const patch = await orderStock(tx, { ...order, trackStock: false, stockApplied: to !== 'confirmed', stockLines: [{ itemId: 'item', qty: 2, taken: [] }] }, 'order', to, op, dependencies);
    assert.deepEqual(patch, {}, 'disabled stock never takes or restores inventory');
  }
  assert.equal(reads, 0, 'disabled stock performs no transaction reads');
  assert.equal(writes.length, 0, 'disabled stock performs no inventory or movement writes');
  for (const flag of [undefined, true]) {
    reads = 0; writes.length = 0;
    const patch = await orderStock(tx, { ...order, ...(flag === undefined ? {} : { trackStock: flag }) }, 'order', 'confirmed', op, dependencies);
    assert.equal(reads, 1);
    assert.equal(writes.length, 2, 'tracked and legacy orders write stock and its movement');
    assert.equal(writes[0].data.qty, 3);
    assert.equal(writes[1].data.delta, -2);
    assert.equal(patch.stockApplied, true);
    reads = 0; writes.length = 0;
    const restored = await orderStock(tx, { ...order, ...patch, ...(flag === undefined ? {} : { trackStock: flag }) }, 'order', 'returned', op, dependencies);
    assert.equal(reads, 1);
    assert.equal(writes[0].data.qty, 7);
    assert.equal(writes[1].data.delta, 2);
    assert.equal(restored.stockRestored, true);
  }
  console.log('✓ disabled stock is a no-op; tracked and legacy orders still take and restore stock');
}
main().catch(e => { console.error(e); process.exitCode = 1; });
