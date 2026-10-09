import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { reconcileLedger } from '../money/server/reconcile';
import { businessStartOfDayMsForYmd } from '../tz';

async function main() {
  const day = new Date(businessStartOfDayMsForYmd('2026-10-08') + 1000);
  const old = new Date(businessStartOfDayMsForYmd('2026-10-02'));
  const tasks = Array.from({ length: 31 }, (_, i) => ({ id: 't' + i, value: { financialPaid: i === 0 ? 100 : 0, updatedAt: day, createdAt: old } }));
  tasks.push({ id: 'client', value: { financialPaid: 20, updatedAt: day, createdAt: old } });
  const data: Record<string, Array<{ id: string; value: any }>> = {
    tasks,
    orders: [{ id: 'o', value: { collectedVerified: 30, updatedAt: day } }],
    money_allocations: [
      { id: 'old', value: { target: { type: 'task', id: 't0' }, amount: 60, allocatedAt: old } },
      { id: 'new', value: { target: { type: 'task', id: 't0' }, amount: 50, allocatedAt: day } },
      { id: 'reverse', value: { target: { type: 'task', id: 't0' }, amount: -10, allocatedAt: day } },
      { id: 'order', value: { target: { type: 'order', id: 'o' }, amount: 30, allocatedAt: old } },
    ],
  };
  const inSizes: number[] = [];
  let saved: any;
  const field = (row: any, name: string) => name.split('.').reduce((v, k) => v?.[k], row);
  const scalar = (v: any) => v instanceof Date ? v.getTime() : v?.toMillis ? v.toMillis() : v;
  function query(name: string, filters: Array<[string, string, any]> = [], max = Infinity, after?: string): any {
    return {
      where: (f: string, op: string, v: any) => { if (op === 'in') { assert.ok(v.length <= 30); inSizes.push(v.length); } return query(name, [...filters, [f, op, v]], max, after); },
      orderBy: () => query(name, filters, max, after),
      limit: (n: number) => query(name, filters, n, after),
      startAfter: (doc: any) => query(name, filters, max, doc.id),
      doc: (id: string) => ({ name, id, set: async (report: any) => { saved = report; } }),
      get: async () => {
        assert.ok(filters.length, 'No unbounded collection reads');
        let rows = (data[name] || []).filter(row => filters.every(([f, op, v]) => {
          const actual = scalar(field(row.value, f));
          return op === 'in' ? v.includes(actual) : op === '==' ? actual === v : op === '>=' ? actual >= scalar(v) : actual < scalar(v);
        }));
        if (after) rows = rows.slice(rows.findIndex(r => r.id === after) + 1);
        const docs = rows.slice(0, max).map(r => ({ id: r.id, data: () => r.value }));
        return { docs, size: docs.length };
      },
    };
  }
  const db = {
    collection: (name: string) => query(name),
    getAll: async (...refs: any[]) => refs.map(ref => { const found = data[ref.name].find(r => r.id === ref.id); return { id: ref.id, exists: !!found, data: () => found?.value }; }),
  } as unknown as Firestore;
  const report = await reconcileLedger(db, '2026-10-08');
  assert.equal(report.touched, 33);
  assert.equal(report.mismatches.length, 1);
  assert.equal(report.mismatches[0].targetId, 'client');
  assert.equal(report.mismatches[0].likelyCause, 'client_write_not_hooked');
  assert.deepEqual(saved, report);
  assert.ok(inSizes.includes(30));
  await assert.rejects(() => reconcileLedger(db, '2026-02-31'));
  console.log('✓ Cumulative reconciliation, negative reversals, changed targets, target types, bounded chunks');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
