import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { KPI_DICTIONARY } from '../kpi/dictionary';
import { createPolicyVersion, effectivePolicy, listPolicyVersions } from '../kpi/server/policy-store';
import { closeCycle, reopenCycle, closedCycleVersion, assertCycleWritable } from '../kpi/server/cycle-store';
import { saveManual } from '../kpi/server/manual-writes';
import { createAssessment } from '../kpi/server/assessment-store';
import { recordCourseResult } from '../kpi/server/course-assessment';
import { cycleBounds } from '../kpi/cycle';

type Row = Record<string, any>;
class Ref {
  constructor(readonly store: Store, readonly collectionName: string, readonly id: string) {}
  get path() { return this.collectionName + '/' + this.id; }
  collection(name: string) { return new Query(this.store, this.path + '/' + name); }
  async get() { return { ref: this, id: this.id, exists: this.store.rows.has(this.path), data: () => this.store.rows.get(this.path) }; }
}
class Query {
  constructor(readonly store: Store, readonly name: string, readonly filters: [string, string, unknown][] = [], readonly orders: [string, string][] = [], readonly cap?: number) {}
  doc(id = 'auto-' + ++this.store.serial) { return new Ref(this.store, this.name, id); }
  where(field: string, op: string, value: unknown) { return new Query(this.store, this.name, [...this.filters, [field, op, value]], this.orders, this.cap); }
  orderBy(field: string, direction: string) { return new Query(this.store, this.name, this.filters, [...this.orders, [field, direction]], this.cap); }
  limit(cap: number) { return new Query(this.store, this.name, this.filters, this.orders, cap); }
  async get() {
    assert.ok(this.cap && this.cap <= 501, 'Queries must be bounded');
    this.store.queries.push(this);
    const paths = [...this.store.rows.keys()].filter(p => p.startsWith(this.name + '/') && !p.slice(this.name.length + 1).includes('/'));
    const docs = await Promise.all(paths.map(p => this.doc(p.slice(this.name.length + 1)).get()));
    const rows = docs.filter(d => this.filters.every(([field, op, value]) => op === '==' ? d.data()![field] === value : d.data()![field] <= (value as string)));
    rows.sort((a, b) => {
      for (const [field, direction] of this.orders) {
        const av = a.data()![field], bv = b.data()![field];
        const order = av < bv ? -1 : av > bv ? 1 : 0;
        if (order) return order * (direction === 'desc' ? -1 : 1);
      }
      return 0;
    });
    return { docs: rows.slice(0, this.cap) };
  }
}
class Store {
  serial = 0;
  rows = new Map<string, Row>();
  queries: Query[] = [];
  collection(name: string) { return new Query(this, name); }
  get db() { return this as unknown as Firestore; }
  async runTransaction<T>(fn: (tx: Transaction) => Promise<T>) {
    const pending: { ref: Ref; row: Row; merge: boolean }[] = [];
    const tx = {
      get: async (ref: Ref | Query) => { assert.equal(pending.length, 0, 'Read before write'); return ref.get(); },
      set: (ref: Ref, row: Row, options?: { merge: boolean }) => pending.push({ ref, row, merge: options?.merge ?? false }),
      create: (ref: Ref, row: Row) => { assert.ok(!this.rows.has(ref.path), 'Immutable version must never be overwritten'); pending.push({ ref, row, merge: false }); },
    } as unknown as Transaction;
    const result = await fn(tx);
    pending.forEach(p => this.rows.set(p.ref.path, p.merge ? { ...this.rows.get(p.ref.path), ...p.row } : p.row));
    return result;
  }
}
const cycle = '2026-10';
const at = new Date(cycleBounds(cycle).endMs);
const input = { uid: 'E1', cycleKey: cycle, type: 'english' as const, source: 'manual' as const, contentVersion: 'v1', score: 85 };
const snapshot = (score: number) => ({
  statements: [{ uid: 'E1', inputs: { collected: 30000, provenance: { 11: { source: 'manual', enteredBy: 'owner-token' } } }, policyVersionId: 'code-v1', kpi: { score, rating: 'ممتاز' }, rank: { rank: 1, of: 1 } }],
  moderators: [{ uid: 'E1', name: 'E1' }], performanceSources: [{ uid: 'E1', days: [], card: { score } }],
  team: [{ uid: 'E1', scorecard: { score }, rank: { rank: 1, of: 1 } }], report: { moderators: [{ uid: 'E1', activeMinutes: 7800 }], team: {}, events: [], teamCounters: {} },
});
async function main() {
  const store = new Store();
  store.rows.set('users/E1', { role: 'moderator' });
  assert.equal((await effectivePolicy(store.db, cycle)).id, 'code-v1');
  const version1 = await createPolicyVersion(store.db, { effectiveFrom: '2026-11', dictionary: KPI_DICTIONARY, reason: 'first' }, 'owner-token', new Date('2026-10-12'));
  const version2 = await createPolicyVersion(store.db, { effectiveFrom: '2026-11', dictionary: { ...KPI_DICTIONARY, missingInputs: 'zero' }, reason: 'second' }, 'owner-token', new Date('2026-10-13'));
  assert.equal((await effectivePolicy(store.db, cycle)).id, 'code-v1', 'Future version cannot affect earlier cycle');
  assert.equal((await effectivePolicy(store.db, '2026-11')).id, version2.id, 'Latest effective date then latest createdAt');
  assert.equal(store.rows.get('kpi_policy/' + version1.id)?.dictionary.missingInputs, 'normalize', 'Old version unchanged');
  assert.equal(store.rows.get('kpi_policy/' + version2.id)?.createdBy, 'owner-token');
  assert.equal((await listPolicyVersions(store.db)).length, 2);
  await assert.rejects(createPolicyVersion(store.db, { effectiveFrom: cycle, dictionary: KPI_DICTIONARY, reason: 'current' }, 'owner-token', new Date('2026-10-12')), /أكدي/);
  await assert.rejects(createPolicyVersion(store.db, { effectiveFrom: cycle, dictionary: KPI_DICTIONARY, reason: 'backdate', confirmCurrent: true }, 'owner-token', at), /سابقة/);
  await assert.rejects(createPolicyVersion(store.db, { effectiveFrom: '2026-11', dictionary: KPI_DICTIONARY, reason: 'forged', createdBy: 'attacker' }, 'owner-token', at));
  let prepared = 0;
  await assert.rejects(closeCycle(store.db, cycle, 'owner-token', async () => { prepared++; return snapshot(100); }, new Date(at.getTime() - 1)), /انتهاء/);
  assert.equal(prepared, 0);
  assert.equal(await closedCycleVersion(store.db, cycle), null);
  const first = await closeCycle(store.db, cycle, 'owner-token', async () => {
    assert.equal(store.rows.get('kpi_cycle/' + cycle)?.state, 'closing');
    await assert.rejects(saveManual(store.db, { cycle, uid: 'E1' }, { quality: .9 }, 'owner-token', at), /مقفولة/);
    await assert.rejects(createAssessment(store.db, input, 'owner-token', at), /مقفولة/);
    return snapshot(100);
  }, at);
  assert.equal(store.rows.get('kpi_cycle/' + cycle)?.state, 'closed');
  const frozen = await closedCycleVersion(store.db, cycle);
  assert.deepEqual(frozen?.statements[0], snapshot(100).statements[0]);
  assert.equal(frozen?.team[0].rank.rank, 1);
  assert.equal(frozen?.report.moderators[0].activeMinutes, 7800);
  assert.equal(frozen?.closedBy, 'owner-token');
  await assert.rejects(closeCycle(store.db, cycle, 'owner-token', async () => snapshot(90), at), /مقفولة/);
  await assert.rejects(saveManual(store.db, { cycle, uid: 'E1' }, { quality: .9 }, 'owner-token', at), /مقفولة/);
  await assert.rejects(createAssessment(store.db, input, 'owner-token', at), /مقفولة/);
  await assert.rejects(store.runTransaction(tx => recordCourseResult(tx, store.db, { uid: 'E1', courseId: 'c1', passed: true }, 'v1', 'owner-token', new Date('2026-10-12'))), /مقفولة/, 'Parallel course assessment path also fenced');
  await assert.rejects(reopenCycle(store.db, cycle, 'owner-token', ''), /سبب/);
  assert.equal(store.rows.get('kpi_cycle/' + cycle)?.state, 'closed');
  await reopenCycle(store.db, cycle, 'owner-token', 'تصحيح موثق');
  await saveManual(store.db, { cycle, uid: 'E1' }, { quality: .9 }, 'owner-token', at);
  assert.equal(await closedCycleVersion(store.db, cycle), null);
  const second = await closeCycle(store.db, cycle, 'owner-token', async () => snapshot(95), at);
  assert.notEqual(second.versionId, first.versionId);
  const oldPath = `kpi_cycle/${cycle}/versions/${first.versionId}/employees/E1`;
  assert.equal(store.rows.get(oldPath)?.statement.kpi.score, 100, 'Reopen/reclose never overwrites original snapshot');
  assert.equal((await closedCycleVersion(store.db, cycle))?.statements[0].kpi.score, 95);
  await reopenCycle(store.db, cycle, 'owner-token', 'تجربة فشل');
  await assert.rejects(closeCycle(store.db, cycle, 'owner-token', async () => { throw new Error('source failure'); }, at), /source failure/);
  assert.equal(store.rows.get('kpi_cycle/' + cycle)?.state, 'open', 'Failed preparation releases own fence');
  assert.equal(store.rows.get(oldPath)?.statement.kpi.score, 100);
  await assert.rejects(closeCycle(store.db, cycle, 'owner-token', async () => {
    await reopenCycle(store.db, cycle, 'owner-token', 'إلغاء القفل الجاري');
    return snapshot(1);
  }, at), /تغيرت حالة/);
  await assert.rejects(closeCycle(store.db, cycle, 'owner-token', async () => ({ ...snapshot(1), statements: [{ uid: 'E1', payload: 'x'.repeat(900001) }] }), at), /أكبر/);
  assert.equal(store.rows.get('kpi_cycle/' + cycle)?.state, 'open');
  // Effective version writes also share the cycle fence.
  store.rows.set('kpi_cycle/2026-11', { state: 'closed' });
  await assert.rejects(createPolicyVersion(store.db, { effectiveFrom: '2026-11', dictionary: KPI_DICTIONARY, reason: 'closed' }, 'owner-token', new Date('2026-10-12')), /مقفولة/);
  assert.ok(store.queries.every(q => q.cap !== undefined));
  const audit = [...store.rows].filter(([p]) => p.startsWith('audit_log/')).map(([, r]) => r);
  assert.ok(audit.some(a => a.action === 'kpi_cycle.reopen' && a.reason === 'تصحيح موثق'));
  const rules = readFileSync('firestore.rules', 'utf8');
  for (const collection of ['kpi_policy', 'kpi_cycle']) assert.ok(rules.includes(`match /${collection}/`));
  assert.ok(rules.includes('match /employees/{uid}'));
  await store.runTransaction(tx => assertCycleWritable(tx, store.db, cycle));
  console.log('KPI policy/cycle: dated fallback, immutable versions, bounds, end-date gate, provenance/rank freeze, write fences, reopen history, failure recovery and superseded close fence passed');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
