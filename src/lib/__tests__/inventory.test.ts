import assert from 'node:assert/strict';
import { Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { applyStockDelta, inventoryId, stockLines, stockAction } from '../orders/inventory';
import { orderStock } from '../orders/server/inventory-store';
assert.equal(applyStockDelta(5, -5), 0);
assert.equal(applyStockDelta(0, 3), 3);
assert.throws(() => applyStockDelta(1, -2), /رصيد المخزون لا يكفي/);
assert.throws(() => applyStockDelta(1, NaN));
assert.notEqual(inventoryId('a', 'b__c', 'd', ''), inventoryId('a', 'b', 'c__d', ''));
assert.equal(stockAction('cancelled', true, true), null);
assert.equal(stockAction('returned', false, false), null);
assert.deepEqual(stockLines([{ catalogItemId: 'a', qty: 2 }, { catalogItemId: 'a', qty: 3 }, { qty: 7 }]), [{ itemId: 'a', color: '', size: '', qty: 5 }]);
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
      set: (ref: any, data: any) => { writing = true; pending.push([ref.path, data]); },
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
  stored.set(key, { qty: 5 });
  await run('confirmed');
  assert.equal(stored.get(key).qty, 2);
  assert.equal(order.stockApplied, true);
  await run('confirmed');
  assert.equal(stored.get(key).qty, 2);
  await run('returned');
  assert.equal(stored.get(key).qty, 5);
  await run('cancelled');
  assert.equal(stored.get(key).qty, 5);
  assert.equal([...stored.keys()].filter(k => k.startsWith('inventory_movements/')).length, 2);
  console.log('✓ stock math, grouping, atomic failure and exactly-once restoration with injected transaction');
}
main().catch(e => { console.error(e); process.exitCode = 1; });
