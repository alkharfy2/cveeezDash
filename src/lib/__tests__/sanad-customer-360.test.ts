import './sanad-test-guard';
import assert from 'node:assert/strict';
import { buildCustomer360, mergePurchases } from '../inbox/customer-360';

async function main() {
  const sale = { id: 'sanad_sale', sanad: { planId: 'monthly' }, conversationId: 'conv', packageName: 'اشتراك سند',
    finalAmount: 250, paymentStatus: 'paid', createdAt: '2026-12-09' };
  const merged = mergePurchases([], [], [sale, sale, { ...sale, id: 'pending', paymentStatus: 'pending' },
    { id: 'ordinary', packageName: 'CV', finalAmount: 500, paymentStatus: 'paid' }]);
  assert.equal(merged.available, true); assert.equal(merged.totalPaid, 250); assert.equal(merged.totalCount, 2);
  assert.equal(merged.items[0].type, 'sanad'); assert.equal(merged.items[0].title, sale.packageName);
  assert.equal(merged.items[0].paid, 250); assert.equal(merged.items[0].total, 250);
  assert.equal(merged.items.find(i => i.id === 'pending')?.paid, 0);
  const queries: { name: string; where: unknown[]; cap: number }[] = [];
  const db = {
    collection(name: string) {
      const spec = { name, where: [] as unknown[], cap: 0 };
      const query = { where(...args: unknown[]) { spec.where = args; return query; }, orderBy() { return query; },
        limit(cap: number) { spec.cap = cap; return query; },
        async get() { queries.push(spec); return { docs: name === 'sales' ? [{ id: sale.id, data: () => sale }] : [] }; } };
      return query;
    },
    async getAll() { return []; },
  };
  const data = await buildCustomer360(db, { id: 'conv', channel: 'gateway' }, { uid: 'admin', role: 'admin' }, []);
  assert.equal(data.purchases.available, true); assert.equal(data.purchases.totalPaid, 250); assert.equal(data.purchases.reason, undefined);
  assert.deepEqual(queries.find(q => q.name === 'sales'), { name: 'sales', where: ['conversationId', '==', 'conv'], cap: 10 });
  assert(!queries.some(q => q.name === 'tasks' || q.name === 'orders'));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
