import assert from 'node:assert/strict';
import type { Firestore, DocumentData } from 'firebase-admin/firestore';
import { payrollV4 } from '../payroll-v4';
import { recordRefund, voidRefund, classifyRefunds } from '../kpi/server/refunds';
import { approveStatement, payrollLines } from '../kpi/server/approve-statement';
import { applyEntries, isLivePayrollEntry, voidPayrollEntryFields } from '../payroll';
import { createCapabilityGuard } from '../access/guard';
import { NextResponse } from 'next/server';
import type { PayrollEntry, UserPayout } from '../types';

// DI only: no Firebase initialization, module loader patching, or network.
class MemoryDb {
  data = new Map<string, DocumentData>();
  commits: { kind: string; path: string; data: DocumentData }[][] = [];
  seq = 0;
  collection(path: string) { return new Ref(this, path, false); }
  async runTransaction<T>(fn: (tx: any) => Promise<T>) {
    const writes: { kind: string; path: string; data: DocumentData }[] = [];
    const tx = {
      get: async (ref: Ref) => {
        assert.equal(writes.length, 0, 'Firestore forbids reads after writes');
        if (ref.isDoc) return { id: ref.id, ref, exists: this.data.has(ref.path), data: () => this.data.get(ref.path) };
        const docs = [...this.data].filter(([path, data]) => path.startsWith(ref.path + '/') && path.slice(ref.path.length + 1).indexOf('/') === -1 && ref.filters.every(([k, v]) => data[k] === v)).map(([path, data]) => ({ id: path.split('/').at(-1)!, ref: new Ref(this, path, true), data: () => data }));
        return { docs };
      },
      create: (ref: Ref, data: DocumentData) => { assert.ok(!this.data.has(ref.path), 'create collision'); writes.push({ kind: 'create', path: ref.path, data }); },
      update: (ref: Ref, data: DocumentData) => { assert.ok(this.data.has(ref.path)); writes.push({ kind: 'update', path: ref.path, data }); },
      set: (ref: Ref, data: DocumentData) => writes.push({ kind: 'set', path: ref.path, data }),
    };
    const result = await fn(tx);
    for (const w of writes) this.data.set(w.path, w.kind === 'update' ? { ...this.data.get(w.path), ...w.data } : w.data);
    this.commits.push(writes);
    return result;
  }
  asFirestore() { return this as unknown as Firestore; }
}
class Ref {
  constructor(public db: MemoryDb, public path: string, public isDoc: boolean, public filters: [string, unknown][] = []) {}
  limit() { return this; }
  get id() { return this.path.split('/').at(-1)!; }
  doc(id = 'auto' + ++this.db.seq) { return new Ref(this.db, this.path + '/' + id, true); }
  collection(name: string) { return new Ref(this.db, this.path + '/' + name, false); }
  where(field: string, op: string, value: unknown) { assert.equal(op, '=='); return new Ref(this.db, this.path, false, [...this.filters, [field, value]]); }
}
const owner = { uid: 'owner-token', name: 'Owner', role: 'admin' };
const input = { workingDays: 26, collected: 1000, totalCollected: 1000, adSpend: 0, refunds: 0, score: 80, lateStartMinutes: 0, replyDelayMinutes: 0, targetActive: 0, activeMinutes: 0, presentDays: 26, absenceDays: 0, manualNet: 0 };
async function main() {
  const db = new MemoryDb();
  db.data.set('orders/order1', { kind: 'service', status: 'active', closerUid: 'employee', collectedVerified: 100 });
  db.data.set('tasks/task1', { moderatorId: 'employee', financialPaid: 50, paymentVerified: true });
  const refundInput = { targetId: 'order1', targetType: 'order', amount: 60, date: '2026-10-08T12:00:00Z', reason: 'Returned payment', method: 'cash', by: 'forged-user' };
  await assert.rejects(recordRefund(db.asFirestore(), { ...refundInput, amount: 101 }, owner), /exceeds/);
  assert.equal(db.commits.length, 0, 'rejection writes nothing');
  await assert.rejects(recordRefund(db.asFirestore(), refundInput, { ...owner, role: 'moderator' }), /Admin/);
  db.data.set('tasks/unverified', { moderatorId: 'employee', financialPaid: 100, paymentVerified: false });
  await assert.rejects(recordRefund(db.asFirestore(), { ...refundInput, targetId: 'unverified', targetType: 'task', amount: 1 }, owner), /exceeds/);
  const r = await recordRefund(db.asFirestore(), refundInput, owner);
  const refund = db.data.get('refunds/' + r.id)!;
  assert.equal(refund.by, owner.uid);
  assert.equal(refund.cycleKey, '2026-10');
  assert.equal(refund.appliesToCycle, '2026-10');
  assert.equal(refund.kind, 'in_cycle');
  assert.equal(refund.closerUid, 'employee');
  assert.equal(db.data.get('money_events/' + refund.moneyEventId)!.amount, -60);
  assert.equal(db.commits.at(-1)!.filter(w => w.path.startsWith('audit_log/')).length, 1);
  await assert.rejects(recordRefund(db.asFirestore(), { ...refundInput, amount: 41 }, owner), /exceeds/);
  await assert.rejects(recordRefund(db.asFirestore(), { ...refundInput, targetId: 'task1', targetType: 'task', amount: 51 }, owner), /exceeds/);
  await assert.rejects(voidRefund(db.asFirestore(), { id: r.id, reason: ' ' }, owner));
  await voidRefund(db.asFirestore(), { id: r.id, reason: 'Mistaken entry' }, owner);
  const voided = db.data.get('refunds/' + r.id)!;
  assert.equal(voided.voided, true);
  assert.equal(voided.voidReason, 'Mistaken entry');
  assert.equal(voided.voidedBy, owner.uid);
  assert.equal(db.data.get('money_events/' + voided.reversalEventId)!.amount, 60);
  const count = db.data.size;
  await voidRefund(db.asFirestore(), { id: r.id, reason: 'Retry' }, owner);
  assert.equal(db.data.size, count, 'void retry emits no second reversal');
  await recordRefund(db.asFirestore(), { ...refundInput, amount: 100 }, owner);

  const closed = new MemoryDb();
  closed.data.set('tasks/task1', { moderatorId: 'employee', financialPaid: 100, paymentVerified: true });
  closed.data.set('payroll_statements/2026-10__employee', { approved: true });
  closed.data.set('payroll_statements/2026-11__employee', { approved: true });
  const routedId = (await recordRefund(closed.asFirestore(), { ...refundInput, targetType: 'task', targetId: 'task1', amount: 40 }, owner)).id;
  const routed = closed.data.get('refunds/' + routedId)!;
  assert.equal(routed.cycleKey, '2026-10');
  assert.equal(routed.appliesToCycle, '2026-12', 'Skip every already approved cycle');
  assert.equal(routed.kind, 'after_payroll');
  assert.deepEqual(classifyRefunds([routed], []), { inCycle: 0, afterPayroll: 40 });
  assert.equal(payrollV4({ ...input, ...{ afterPayrollRefunds: 40 } }).finalSalary, Number(payrollV4(input).finalSalary) - 40);
  closed.data.set('tasks/other', { moderatorId: 'other', financialPaid: 100, paymentVerified: true });
  const openId = (await recordRefund(closed.asFirestore(), { ...refundInput, targetType: 'task', targetId: 'other', amount: 10 }, owner)).id;
  assert.equal(closed.data.get('refunds/' + openId)!.appliesToCycle, '2026-10', 'Approval is moderator specific');

  const inCycle = payrollV4({ ...input, refunds: 1500 });
  assert.equal(inCycle.commission, 0);
  assert.equal(inCycle.finalSalary, 3150);
  assert.equal(inCycle.commissionDeficit, 500);
  assert.equal(payrollV4({ ...input, adSpend: 2000 }).commissionDeficit, 0, 'ad loss is not a refund carry');
  const later = payrollV4({ ...input, afterPayrollRefunds: 4000 });
  assert.equal(later.finalSalary, 0);
  assert.equal(later.unrecoveredCarry, 820);
  const next = payrollV4({ ...input, previousCommissionCarry: 500, previousUnrecoveredCarry: 820 });
  assert.equal(next.commission, 0);
  assert.equal(next.commissionDeficit, 470);
  assert.equal(next.finalSalary, 2330);
  assert.equal(next.unrecoveredCarry, 0);
  assert.deepEqual(classifyRefunds([{ targetId: 'old', targetType: 'task', amount: 200 }, { targetId: 'new', targetType: 'order', amount: 100 }, { targetId: 'old', targetType: 'task', amount: 999, voided: true }], [{ snapshot: { sales: [{ id: 'old', source: 'tasks', counted: true, amount: 500 }] } }]), { inCycle: 100, afterPayroll: 200 });

  const p = new MemoryDb();
  p.data.set('users/employee', { payrollPolicyVersion: 4 });
  const cycle = '2026-10';
  const legacy = { userId: 'employee', amount: 20, source: 'manual', monthKey: cycle };
  p.data.set('payroll_entries/legacy', legacy);
  p.data.set('payroll_entries/v4_2026-09_employee_base_salary', { ...legacy, payrollPolicyVersion: 3 });
  const snapshot = { cycle, uid: 'employee', previousApprovedVersionId: null, payroll: payrollV4(input), sales: [] };
  await approveStatement(p.asFirestore(), { cycleKey: cycle, uid: 'employee', versionId: 'one' }, owner, snapshot);
  const writes = p.commits.at(-1)!;
  assert.ok(writes.some(w => w.path === 'payroll_statements/2026-10__employee/versions/one' && w.data.approved));
  assert.ok(writes.some(w => w.path === 'payroll_entries/v4_2026-10_employee_base_salary' && w.data.monthKey === cycle));
  const n = p.data.size;
  await approveStatement(p.asFirestore(), { cycleKey: cycle, uid: 'employee', versionId: 'one' }, owner);
  assert.equal(p.data.size, n, 'same version retry is idempotent');
  const updated = { ...snapshot, payroll: payrollV4({ ...input, baseSalary: 4000 }) };
  await approveStatement(p.asFirestore(), { cycleKey: cycle, uid: 'employee', versionId: 'two' }, owner, updated);
  const history = p.data.get('payroll_entries/v4_2026-10_employee_history_two_base_salary')!;
  assert.deepEqual({ voided: history.voided, amount: history.amount, amountBeforeVoid: history.amountBeforeVoid, voidReason: history.voidReason, voidedBy: history.voidedBy }, voidPayrollEntryFields({ amount: 3000 }, 'إعادة اعتماد', owner.uid));
  assert.equal(isLivePayrollEntry(history), false);
  assert.equal(p.data.get('payroll_entries/v4_2026-10_employee_base_salary')!.amount, 4000);
  assert.equal(p.data.get('payroll_entries/legacy'), legacy, 'manual entries untouched');
  assert.equal(p.data.get('payroll_entries/v4_2026-09_employee_base_salary')!.payrollPolicyVersion, 3);
  assert.ok(p.commits.flat().every(w => ['create', 'set', 'update'].includes(w.kind)), 'no deletion operation available');
  const live = [...p.data].filter(([path, data]) => path.startsWith('payroll_entries/v4_2026-10_') && isLivePayrollEntry(data)).map(([path, data]) => ({ id: path.split('/').at(-1), ...data })) as PayrollEntry[];
  assert.equal(applyEntries({ salary: 9999 } as UserPayout, live).salary, updated.payroll.finalSalary, 'legacy reader uses approved total once');
  p.data.set('users/legacy-user', { payrollPolicyVersion: 3 });
  await assert.rejects(approveStatement(p.asFirestore(), { cycleKey: cycle, uid: 'legacy-user', versionId: 'bad' }, owner, snapshot), /policy 4/);
  await assert.rejects(approveStatement(p.asFirestore(), { cycleKey: cycle, uid: 'employee', versionId: 'bad' }, { ...owner, role: 'moderator' }, snapshot), /Owner/);
  assert.throws(() => payrollLines({ ...snapshot.payroll, missing: ['score'] }), /Incomplete/);
  assert.throws(() => payrollLines({ ...snapshot.payroll, base: NaN }), /Invalid/);
  p.data.set('refunds/stale', { targetId: 'old-task', targetType: 'task', cycleKey: '2026-09', appliesToCycle: cycle, kind: 'after_payroll', closerUid: 'employee', amount: 10, voided: false });
  const beforeReject = p.commits.length;
  await assert.rejects(approveStatement(p.asFirestore(), { cycleKey: cycle, uid: 'employee', versionId: 'stale' }, owner, snapshot), /Refund evidence changed/);
  assert.equal(p.commits.length, beforeReject, 'stale evidence rejects atomically');
  p.data.set('refunds/stale', { ...p.data.get('refunds/stale'), voided: true });
  p.data.set('payroll_statements/2026-11__employee', { uid: 'employee', cycleKey: '2026-11', approved: true, approvedVersionId: 'later' });
  await assert.rejects(approveStatement(p.asFirestore(), { cycleKey: cycle, uid: 'employee', versionId: 'locked' }, owner, snapshot), /later cycle/);

  const frozenDb = new MemoryDb();
  const frozenSnapshot = { ...snapshot, refundRows: [{ id: 'frozen-refund', amount: 1 }], payroll: updated.payroll };
  frozenDb.data.set('kpi_cycle/' + cycle, { state: 'closed', versionId: 'close1' });
  frozenDb.data.set('kpi_cycle/' + cycle + '/versions/close1', { moderators: [{ uid: 'employee', payrollPolicyVersion: 4 }] });
  frozenDb.data.set('kpi_cycle/' + cycle + '/versions/close1/employees/employee', { statement: frozenSnapshot });
  // Current user policy, refunds and calculations have changed after closing.
  frozenDb.data.set('users/employee', { payrollPolicyVersion: 3 });
  frozenDb.data.set('refunds/new', { appliesToCycle: cycle, closerUid: 'employee', amount: 999 });
  await approveStatement(frozenDb.asFirestore(), { cycleKey: cycle, uid: 'employee', versionId: 'frozen' }, owner, snapshot, snapshot);
  assert.deepEqual(frozenDb.data.get('payroll_statements/' + cycle + '__employee')!.snapshot, frozenSnapshot);
  assert.deepEqual(frozenDb.data.get('payroll_entries/v4_' + cycle + '_employee_base_salary')!.approvedPayroll, frozenSnapshot.payroll);
  // The saved-version route must also approve the frozen snapshot, not an old saved preview.
  frozenDb.data.set('payroll_statements/' + cycle + '__employee/versions/preview', { snapshot });
  await approveStatement(frozenDb.asFirestore(), { cycleKey: cycle, uid: 'employee', versionId: 'preview' }, owner, undefined, snapshot);
  assert.deepEqual(frozenDb.data.get('payroll_statements/' + cycle + '__employee/versions/preview')!.snapshot, frozenSnapshot);
  frozenDb.data.set('kpi_cycle/' + cycle, { state: 'closing' });
  const commitsBefore = frozenDb.commits.length;
  await assert.rejects(approveStatement(frozenDb.asFirestore(), { cycleKey: cycle, uid: 'employee', versionId: 'blocked' }, owner, snapshot), /جارٍ قفل/);
  assert.equal(frozenDb.commits.length, commitsBefore);
  frozenDb.data.set('kpi_cycle/' + cycle, { state: 'closed', versionId: 'missing' });
  await assert.rejects(approveStatement(frozenDb.asFirestore(), { cycleKey: cycle, uid: 'employee', versionId: 'missing' }, owner, snapshot), /غير موجودة/);

  const guard = createCapabilityGuard({ verifyToken: async () => ({ uid: 'token-user' }), loadUser: async () => ({ role: 'admin', name: 'Owner' }) });
  for (const cap of ['kpi.refund', 'kpi.statement.approve']) {
    const actor = await guard(new Request('http://local', { headers: { authorization: 'Bearer test' } }), cap);
    assert.ok(!(actor instanceof NextResponse));
    assert.equal(actor.uid, 'token-user');
    assert.equal((await guard(new Request('http://local'), cap) as NextResponse).status, 401);
  }
  console.log('payroll v4 refunds, carries, atomic approvals, legacy mapping and token identity passed');
}
main().catch(e => { console.error(e); process.exitCode = 1; });
