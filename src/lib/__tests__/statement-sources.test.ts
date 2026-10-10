import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { Script } from 'node:vm';
import ts from 'typescript';
import { prEvidence } from '../pr/kpis';
import { cycleBounds } from '../kpi/cycle';
import { DEFAULT_ATTENDANCE_SETTINGS } from '../attendance/settings-types';
import type { statementSources, loadStatementCycle } from '../kpi/server/scorecard-sources';
type Row = Record<string, any>;
const time = '2026-10-12T12:00:00Z';
const data: Record<string, Row[]> = {
  users: [{ id: 'mod', role: 'moderator', name: 'Moderator', fixedSalary: 99999 }],
  kpi_manual: [],
  salaries: [{ id: '2026-10', advertisingCost: 0 }],
  tasks: [
    { id: 't1', createdAt: time, moderatorId: 'mod', conversationId: 'customer', financialPaid: 100, financialTotal: 100, hasUnlinkedPayment: true, clientPhone: '0100' },
    { id: 't2', createdAt: time, moderatorId: 'mod', conversationId: 'customer', financialPaid: 100, financialTotal: 50, clientPhone: '0100' },
    { id: 'cancel', createdAt: time, moderatorId: 'mod', status: 'cancelled', financialPaid: 100000 },
    { id: 'ai', createdAt: time, moderatorId: 'ai', financialPaid: 800 },
  ],
  orders: [
    { id: 'o1', collectedVerified: 50, closerUid: 'other', assistUids: ['mod'], status: 'ordered', conversation: { collection: 'whatsapp_conversations', id: 'customer' }, payments: [{ amount: 50, verified: true, verifiedAt: time }] },
    { id: 'o2', closerUid: 'mod', brandId: 'promptmaster', total: 100, collectedVerified: 100, crossSell: true, payments: [{ amount: 100, verified: true, verifiedAt: time }] },
    { id: 'outside', closerUid: 'mod', collectedVerified: 50000, payments: [{ amount: 50000, verified: true, verifiedAt: '2026-11-09T12:00:00Z' }] },
    { id: 'unverified', closerUid: 'mod', payments: [{ amount: 99999, verified: false, verifiedAt: time }] },
  ],
  pr_contacts: [{ id: 'pr', createdBy: 'mod', entityKey: 'school', contactedAt: time, agreement: { status: 'approved', decidedAt: time } }],
  kpi_daily: [
    { id: 'd1', ymd: '2026-10-12', cycleKey: '2026-10', uid: 'mod', customers: ['whatsapp_messages__customer'], firstReplies: { count: 1, sumSec: 80, buckets: [] }, activeMinutes: 300, lateStartMinutes: 10, replyDelayMinutes: 0 },
    { id: 'd2', ymd: '2026-10-13', cycleKey: '2026-10', uid: 'mod', customers: ['whatsapp_messages__customer'], firstReplies: { count: 3, sumSec: 360, buckets: [] }, activeMinutes: 300, lateStartMinutes: 500, replyDelayMinutes: 300 },
  ],
  payroll_entries: [
    { id: 'bonus', userId: 'mod', monthKey: '2026-10', type: 'bonus', amount: 100 },
    { id: 'advance', userId: 'mod', monthKey: '2026-10', type: 'advance', amount: 30 },
    { id: 'auto', userId: 'mod', monthKey: '2026-10', source: 'attendance_auto', type: 'penalty', amount: 1000 },
    { id: 'void', userId: 'mod', monthKey: '2026-10', type: 'penalty', amount: 1000, voided: true },
  ],
};
for (const o of data.orders) { o.updatedAt = time; }
for (const e of data.payroll_entries) { e.createdAt = time; }
const reads: string[] = [];
let now = Date.now();
class TestDate extends Date { static now() { return now; } }
const doc = (row: Row) => ({ id: row.id, exists: true, data: () => Object.fromEntries(Object.entries(row).filter(([k]) => k !== 'id')) });
class Query {
  constructor(readonly collection: string, readonly filters: [string, string, any][] = []) {}
  orderBy() { return this; }
  limit() { return this; }
  where(field: string, op: string, value: any) {
    return new Query(this.collection, [...this.filters, [field, op, value]]);
  }
  async get() {
    reads.push(this.collection);
    if (this.collection === 'payroll_statements') assert.ok(this.filters.some(([field, op]) => field === 'uid' && op === '=='), 'Approved reads must be bounded by uid');
    if (this.collection === 'refunds') assert.ok(this.filters.some(([field, op]) => field === 'appliesToCycle' && op === '=='), 'Refund reads use application cycle');
    return { docs: (data[this.collection] ?? []).filter(row => this.filters.every(([field, op, val]) => {
      if (op === '==') {
        return field.split('.').reduce<any>((r, k) => r?.[k], row) === val;
      }
      const value = field.split('.').reduce<any>((r, k) => r?.[k], row);
      if (op === 'in') { return val.includes(value); }
      const a = Date.parse(value);
      const b = val instanceof Date ? Number(val) : Date.parse(val);
      return op === '>=' ? a >= b : a < b;
    })).map(doc) };
  }
  doc(id: string) {
    return { get: async () => {
      reads.push(this.collection);
      const row = (data[this.collection] ?? []).find(r => r.id === id);
      return row ? doc(row) : { exists: false, data: () => undefined };
    } };
  }
}
const filename = resolve('src/lib/kpi/server/scorecard-sources.ts');
const localRequire = createRequire(filename);
const output = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const moduleMock = { exports: {} as { statementSources: typeof statementSources; loadStatementCycle: typeof loadStatementCycle; invalidateStatementCycle: () => void } };
const requireMock = (name: string) => {
  if (name === '../../firebase-admin') {
    return { getAdminDb: () => ({ collection: (name: string) => new Query(name), runTransaction: (fn: any) => fn({ get: (ref: any) => ref.get() }) }) };
  }
  if (name === '../../attendance/settings-service') {
    return { getAttendanceSettings: async () => { reads.push('settings'); return DEFAULT_ATTENDANCE_SETTINGS; } };
  }
  if (name === '../../attendance/monthly-deductions') {
    return { computeEmployeeMonthSummary: async ({ monthKey }: { monthKey: string }) => { reads.push('attendance'); return ({ dayInputs: monthKey === '2026-10' ? [{ ymd: '2026-10-02', status: 'present_online', earlyLeaveMinutes: 120, onScreenMinutes: 0, targetHours: 7, autoCheckout: true }, { ymd: '2026-10-12', status: 'present_online', lateMinutes: 10 }, { ymd: '2026-10-13', status: 'absent', lateMinutes: 999 }] : [] }); } };
  }
  return localRequire(name);
};
new Script('(function(require, module, exports, Date) {' + output + '\n})', { filename }).runInThisContext()(requireMock, moduleMock, moduleMock.exports, TestDate);
async function main() {
  const bounds = cycleBounds('2026-10');
  const evidence = prEvidence([
    { createdBy: 'mod', entityKey: 'in', contactedAt: '2026-11-08T23:30:00+02:00', agreement: { status: 'approved', decidedAt: '2026-11-08T23:30:00+02:00' } },
    { createdBy: 'mod', entityKey: 'out', contactedAt: '2026-11-09T00:30:00+02:00', agreement: { status: 'approved', decidedAt: '2026-11-09T00:30:00+02:00' } },
  ], 'mod', bounds.startMs, bounds.endMs);
  assert.deepEqual(evidence, { agreements: 1, entitiesContacted: 1 });
  assert.equal(prEvidence([{ createdBy: 'mod', entityKey: 'timestamp', contactedAt: { toMillis: () => Date.parse('2026-11-08T23:30:00+02:00') } }], 'mod', bounds.startMs, bounds.endMs).entitiesContacted, 1);

  const result = await moduleMock.exports.statementSources('2026-10', 'mod');
  assert.equal(result.settings.baseSalary.value, 3000);
  assert.equal(result.settings.baseSalary.source, 'default');
  assert.equal(result.metrics.meanSec, 110);
  assert.equal(result.metrics.distinctCustomers, 1);
  assert.equal(result.kpi.rows[7].value, 1);
  assert.equal(result.kpi.rows[0].value, 100);
  assert.equal(result.kpi.rows[1].value, 1);
  assert.equal(result.kpi.rows[4].value, 1);
  assert.equal(result.sales[0].flags.includes('possible_quick_create_fully_paid'), false, 'No reliable quick-create origin marker');
  assert.equal(result.sales[0].flags.includes('duplicate_customer_amount'), true);
  assert.equal(result.sales[1].flags.includes('paid_exceeds_total'), true);
  assert.equal(result.payroll.manualNet, 70);
  assert.equal(result.payroll.lateMinutes, 10);
  assert.equal(result.attendance.totals.absentCount, 1);
  assert.equal(result.attendance.totals.earlyLeaveMinutes, 120);
  assert.ok(result.attendance.totals.hoursShortfallDays > 0);
  assert.equal(result.attendance.days[0].autoCheckout, true);
  assert.equal(result.payroll.timeDeductionDays, 1); // One present day missing KPI evidence; other present day met target. Absence excluded.
  assert.equal(result.payroll.adShare, 0);
  assert.equal(typeof result.payroll.finalSalary, 'number');
  assert.deepEqual(result.payroll.missing, []);
  assert.equal(reads.includes('sales'), false);
  data.kpi_manual.push({ id: '2026-10__mod', baseSalary: 4000, pmTargetPerDay: 4, quality: .7 });
  data.salaries[0].advertisingCost = 1150;
  now += 60_000;
  const entered = await moduleMock.exports.statementSources('2026-10', 'mod');
  assert.equal(entered.settings.baseSalary.source, 'manual');
  assert.equal(entered.settings.pmTargetPerDay.value, 4);
  assert.equal(entered.payroll.base, 5076.92);
  assert.equal(entered.payroll.adShare, 121.05); // Confirmed 100 / 950 × 1150; flagged tasks await owner review.
  data.orders.push({ id: 'duplicate', collectedVerified: 100, updatedAt: time, closerUid: 'mod', customer: { phone: '0100' }, payments: [{ amount: 100, verified: true, verifiedAt: time }] });
  data.payroll_entries.push(
    { id: 'november', userId: 'mod', monthKey: '2026-11', createdAt: '2026-11-08T23:30:00+02:00', type: 'bonus', amount: 20 },
    { id: 'outside-date', userId: 'mod', monthKey: '2026-11', createdAt: '2026-11-09T00:30:00+02:00', type: 'bonus', amount: 999 },
    { id: 'explicit-cycle', userId: 'mod', cycleKey: '2026-10', monthKey: '2026-09', type: 'bonus', amount: 10 },
  );
  for (let i = 1; i < 8; i++) { data.users.push({ id: 'mod' + i, role: 'moderator' }); }
  now += 60_000;
  reads.length = 0;
  const shared = await moduleMock.exports.loadStatementCycle('2026-10');
  const all = await Promise.all(data.users.map(u => moduleMock.exports.statementSources('2026-10', u.id, shared)));
  for (const collection of ['tasks', 'orders', 'kpi_daily']) { assert.equal(reads.filter(r => r === collection).length, 1); }
  assert.equal(reads.filter(r => r === 'pr_contacts').length, 2);
  assert.equal(all[0].kpi.rows[0].value, 100);
  assert.equal(all[0].payroll.adShare, 121.05); // Both sides of a duplicate await review company-wide.
  assert.equal(all[0].sales.filter(r => !r.counted).length, 3);
  assert.equal(all[0].payroll.manualNet, 100);
  assert.ok(all[0].sales.find(r => r.id === 'duplicate')?.flags.includes('cross_source_duplicate'));
  const readCount = reads.length;
  const reused = await Promise.all([moduleMock.exports.loadStatementCycle('2026-10'), moduleMock.exports.loadStatementCycle('2026-10')]);
  assert.ok(reused.every(s => s === shared));
  await moduleMock.exports.statementSources('2026-10', 'mod'); // Same entry point used by approval.
  assert.deepEqual(reads.slice(readCount), ['kpi_cycle', 'payroll_statements'], 'Approval rechecks the cycle lock while reusing attendance and all heavy cycle reads');
  await moduleMock.exports.loadStatementCycle('2026-11');
  assert.ok(reads.length > readCount, 'Cache is keyed by cycle');
  for (const status of ['returned', 'cancelled', 'refunded']) {
    data.orders.find(o => o.id === 'duplicate')!.status = status;
    data.refunds = status === 'cancelled' ? [] : [{ id: 'returned-payment', cycleKey: '2026-10', appliesToCycle: '2026-10', closerUid: 'mod', targetId: 'duplicate', targetType: 'order', amount: 100, voided: false }];
    data.orders.find(o => o.id === 'duplicate')!.refundedAmount = status === 'cancelled' ? 0 : 100;
    now += 60_000;
    const before = reads.length;
    const refreshed = await Promise.all([moduleMock.exports.loadStatementCycle('2026-10'), moduleMock.exports.loadStatementCycle('2026-10')]);
    assert.equal(refreshed[0], refreshed[1], 'Concurrent requests share one cycle load');
    assert.equal(reads.slice(before).filter(r => r === 'tasks').length, 1);
    const statement = await moduleMock.exports.statementSources('2026-10', 'mod');
    assert.equal(statement.kpi.rows[0].value, status === 'cancelled' ? 100 : 0, status + ' flagged order stays uncounted; refund dated independently');
    assert.equal(statement.sales.filter(r => !r.counted).length, status === 'cancelled' ? 2 : 3);
    assert.equal(statement.sales.some(r => r.id === 'duplicate'), status !== 'cancelled', 'Keep gross collected sale; subtract dated refunds once');
  }
  data.refunds = [{ id: 'deferred', cycleKey: '2026-10', appliesToCycle: '2026-11', kind: 'after_payroll', closerUid: 'mod', targetId: 'unseen-sale', targetType: 'task', amount: 40, voided: false }];
  now += 60_000;
  const original = await moduleMock.exports.statementSources('2026-10', 'mod');
  assert.deepEqual(original.refundRows, [], 'Deferred refund is excluded from its date cycle');
  const nextStatement = await moduleMock.exports.statementSources('2026-11', 'mod');
  assert.equal(nextStatement.refundRows.length, 1);
  assert.equal(nextStatement.payroll.afterPayrollRefunds, 40, 'Deferred refund deducts whole salary even without a matching historical sale');
  data.course_results = [
    { id: 'course1__mod', courseId: 'course1', uid: 'mod', passed: true, decidedAt: time },
    { id: 'course2__mod', courseId: 'course2', uid: 'mod', passed: false },
    { id: 'course1__other', courseId: 'course1', uid: 'other', passed: true },
  ];
  data.course_results.push(
    { id: 'before', uid: 'mod', passed: true, decidedAt: new Date(bounds.startMs - 1).toISOString() },
    { id: 'start', uid: 'mod', passed: true, decidedAt: new Date(bounds.startMs).toISOString() },
    { id: 'end', uid: 'mod', passed: true, decidedAt: new Date(bounds.endMs).toISOString() },
    { id: 'missing', uid: 'mod', passed: true },
  );
  data.kpi_manual[0].courses = 3;
  moduleMock.exports.invalidateStatementCycle();
  const courseStatement = await moduleMock.exports.statementSources('2026-10', 'mod');
  assert.equal(courseStatement.kpi.rows.find((r: Row) => r.name === 'الكورسات')?.value, 2);
  data.course_results = [];
  moduleMock.exports.invalidateStatementCycle();
  const manualCourseStatement = await moduleMock.exports.statementSources('2026-10', 'mod');
  assert.equal(manualCourseStatement.kpi.rows.find((r: Row) => r.name === 'الكورسات')?.value, 3);
  assert.equal(manualCourseStatement.kpi.rows.find((r: Row) => r.name === 'الكورسات')?.source, 'manual');
  // Ensure conversion is credited by an order alone against existing message-collection keys.
  for (const task of data.tasks) task.conversationId = undefined;
  moduleMock.exports.invalidateStatementCycle();
  const orderConversion = await moduleMock.exports.statementSources('2026-10', 'mod');
  assert.equal(orderConversion.inputs.customers, 1);
  assert.equal(orderConversion.inputs.boughtCustomers, 1);
  console.log('Statement sources passed: cycle evidence, mean, union, flags, manual/default settings and dated refunds');
}
void main().catch(error => {
  console.error(String(error), (error as Error).stack);
  process.exitCode = 1;
});
