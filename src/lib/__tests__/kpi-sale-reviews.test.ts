import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import ts from 'typescript';
import type { DocumentData, Firestore } from 'firebase-admin/firestore';
import { saleLines, reviewedSaleLines, collectedSaleLines, assertSalesReviewed, statementCollected, SALE_FLAG_LABELS } from '../kpi/statement-money';
import { saveSaleReview, saleReviewId, applyStatementSaleReviews } from '../kpi/server/sale-reviews';
import { approveStatement } from '../kpi/server/approve-statement';
import { KPI_DICTIONARY } from '../kpi/dictionary';
import { scorecard, type ScorecardInput } from '../kpi/scorecard';
import { payrollV4 } from '../payroll-v4';
import { cycleBounds } from '../kpi/cycle';
import { fmtMoney, fmtNumber, fmtDate } from '../../components/ds/formatters';

// Transaction DI: the fake exposes no delete operation and enforces read-before-write.
class Store {
  rows = new Map<string, DocumentData>();
  seq = 0;
  collection(path: string) { return new Ref(this, path); }
  get db() { return this as unknown as Firestore; }
  async runTransaction<T>(fn: (tx: any) => Promise<T>) {
    const writes: (() => void)[] = [];
    const tx = { get: async (ref: Ref) => { assert.equal(writes.length, 0); return ref.get(); },
      set: (ref: Ref, row: DocumentData, opt?: { merge: boolean }) => writes.push(() => this.rows.set(ref.path, opt?.merge ? { ...this.rows.get(ref.path), ...row } : row)),
      create: (ref: Ref, row: DocumentData) => { assert.ok(!this.rows.has(ref.path)); writes.push(() => this.rows.set(ref.path, row)); },
      update: (ref: Ref, row: DocumentData) => writes.push(() => this.rows.set(ref.path, { ...this.rows.get(ref.path), ...row })),
    };
    const result = await fn(tx); writes.forEach(w => w()); return result;
  }
}
class Ref {
  constructor(readonly store: Store, readonly path: string, readonly isDoc = false, readonly filters: [string, unknown][] = [], readonly cap = 0) {}
  get id() { return this.path.split('/').at(-1)!; }
  doc(id = 'auto' + ++this.store.seq) { return new Ref(this.store, this.path + '/' + id, true); }
  collection(name: string) { return new Ref(this.store, this.path + '/' + name); }
  where(field: string, op: string, v: unknown) { assert.equal(op, '=='); return new Ref(this.store, this.path, false, [...this.filters, [field, v]], this.cap); }
  limit(n: number) { return new Ref(this.store, this.path, false, this.filters, n); }
  async get(): Promise<any> {
    if (this.isDoc) return { id: this.id, ref: this, exists: this.store.rows.has(this.path), data: () => this.store.rows.get(this.path) };
    assert.ok(this.cap > 0);
    const entries = [...this.store.rows].filter(([p, row]) => p.startsWith(this.path + '/') && !p.slice(this.path.length + 1).includes('/') && this.filters.every(([f, v]) => row[f] === v)).slice(0, this.cap);
    return { docs: entries.map(([p, row]) => ({ id: p.split('/').at(-1), ref: new Ref(this.store, p, true), data: () => row })) };
  }
}
async function main() {
  const cycle = '2026-10', uid = 'employee', bounds = cycleBounds(cycle), at = bounds.startMs + 86400000;
  const rows = (data: DocumentData[]) => ({ docs: data.map(d => ({ id: d.id, data: () => d })) });
  const tasks = rows([
    { id: 't1', moderatorId: uid, createdAt: at, clientPhone: '01000000000', clientName: 'العميل', financialPaid: 500 },
    { id: 't2', moderatorId: uid, createdAt: at, clientPhone: '+201000000000', financialPaid: 500 },
    { id: 'overpaid', moderatorId: uid, createdAt: at, financialPaid: 100, financialTotal: 50 },
    { id: 'quick-looking', moderatorId: uid, createdAt: at, financialPaid: 200, financialTotal: 200, hasUnlinkedPayment: true },
    { id: 'cancelled', moderatorId: uid, createdAt: at, financialPaid: 9000, status: 'cancelled' },
  ]);
  const orders = rows([{ id: 'o1', closerUid: 'other', customer: { phone: '01000000000' }, payments: [{ verified: true, amount: 500, verifiedAt: at }, { verified: false, amount: 9000, verifiedAt: at }] }]);
  const lines = saleLines(tasks, orders, bounds), own = lines.filter(l => l.uid === uid);
  assert.equal(lines.length, 5, 'Flagged task/order lines stay visible');
  assert.equal(own[0].customer, 'العميل');
  assert.equal(own[0].date, at);
  assert.ok(own[0].flags.includes('cross_source_duplicate'));
  assert.ok(own[1].flags.includes('duplicate_customer_amount'));
  assert.deepEqual(own[0].related?.map(l => l.kind + '/' + l.id).sort(), ['order/o1', 'task/t2'], 'Both flags share unique partner evidence');
  assert.deepEqual(own[0].related?.find(l => l.kind === 'order'), { kind: 'order', id: 'o1', uid: 'other', date: at, amount: 500 });
  assert.deepEqual(lines.find(l => l.id === 'o1')?.related?.map(l => l.id).sort(), ['t1', 't2'], 'Orders retain every matched task');
  assert.deepEqual(own[2].flags, ['paid_exceeds_total']);
  assert.equal(own[2].related, undefined, 'Overpayment alone has no duplicate partner');
  assert.equal(SALE_FLAG_LABELS.paid_exceeds_total, 'المدفوع أكبر من سعر المهمة — احتمال دفعة اتحسبت مرتين');
  assert.deepEqual(own[3].flags, [], 'Quick-create origin has no reliable stored marker');
  assert.equal(collectedSaleLines(lines), 200);
  assert.equal(statementCollected(tasks, orders, bounds), 200);
  for (const financialTotal of [100, 200, 0, -1, undefined]) {
    const verified = saleLines(rows([{ id: 'verified', moderatorId: uid, createdAt: at, financialPaid: 100, financialTotal,
      payment1Urls: ['receipt'], linkedSmsPaymentId: 'bank', payment2Urls: ['receipt2'], linkedSmsPaymentId2: 'bank2' }]), rows([]), bounds);
    assert.deepEqual(verified[0].flags, [], 'Receipt plus linked SMS alone is not suspicious; total must be positive and lower than paid');
    assert.equal(collectedSaleLines(verified), 100);
  }
  const { flags: _flags, ...legacyLine } = own[3];
  assert.equal(Object.hasOwn(legacyLine, 'flags'), false);
  assert.doesNotThrow(() => assertSalesReviewed([legacyLine]));
  const legacyReviewed = reviewedSaleLines([legacyLine], []);
  assert.deepEqual(legacyReviewed[0].flags, []);
  assert.equal(collectedSaleLines(legacyReviewed), 200);
  assert.equal(Object.hasOwn(legacyLine, 'flags'), false, 'Normalization does not mutate saved evidence');
  const idOnly = saleLines(rows(['one', 'two', 'three'].map(id => ({ id, moderatorId: id === 'one' ? uid : 'other', createdAt: at, clientId: 'client-record', financialPaid: 50 }))), rows([]), bounds);
  assert.ok(idOnly.every(l => l.flags.includes('duplicate_customer_amount')), 'Client IDs still identify duplicate tasks when phone is missing');
  assert.deepEqual(idOnly.filter(l => l.uid === uid)[0].related, ['two', 'three'].map(id => ({ kind: 'task', id, uid: 'other', date: at, amount: 50 })), 'Employee projection keeps the entire signature group');
  const boundaryPair = saleLines(rows([{ id: 'previous-task', moderatorId: 'other', createdAt: bounds.startMs - 1, clientPhone: '0100', financialPaid: 75 }]), rows([
    { id: 'matched', customer: { phone: '0100' }, payments: [{ verified: true, amount: 75, verifiedAt: bounds.startMs + 1 }] },
    { id: 'unmatched', customer: { phone: '0101' }, payments: [{ verified: true, amount: 75, verifiedAt: at }] },
  ]), bounds);
  assert.deepEqual(boundaryPair[0].flags, ['cross_source_duplicate']);
  assert.deepEqual(boundaryPair[0].related, [{ kind: 'task', id: 'previous-task', uid: 'other', date: bounds.startMs - 1, amount: 75 }], 'Cross-source evidence includes a matched task outside the projection bounds');
  assert.equal(boundaryPair[1].related, undefined, 'Unmatched orders have no partner evidence');
  assert.throws(() => assertSalesReviewed(own), /فيه 3 بيعة/);
  const reviews = own.filter(l => l.flags.length).map(l => ({ ...l, decision: l.id === 't1' ? 'include' as const : 'exclude' as const }));
  const confirmed = reviewedSaleLines(lines, reviews);
  assert.deepEqual(confirmed[0].related, own[0].related, 'Review decisions preserve partner evidence');
  assert.equal(collectedSaleLines(confirmed, uid), 700);
  assertSalesReviewed(confirmed.filter(l => l.uid === uid));

  const owner = { uid: 'owner-token', role: 'admin', name: 'المالك' }, store = new Store();
  const input = { cycleKey: cycle, uid, kind: 'task', id: 't1', decision: 'include', note: 'إيصال صحيح' };
  assert.equal(saleReviewId(cycle, input), saleReviewId(cycle, input));
  assert.notEqual(saleReviewId(cycle, input), saleReviewId(cycle, { ...input, kind: 'order' }));
  await assert.rejects(saveSaleReview(store.db, input, { ...owner, role: 'moderator' }, lines), /للأدمن/);
  await assert.rejects(saveSaleReview(store.db, { ...input, decidedBy: 'forged' }, owner, lines));
  await saveSaleReview(store.db, input, owner, lines);
  await saveSaleReview(store.db, { ...input, decision: 'exclude', note: 'تكرار' }, owner, lines, 1);
  const saved = store.rows.get('kpi_sale_reviews/' + saleReviewId(cycle, input))!;
  assert.equal(saved.history.length, 2); assert.equal(saved.history[0].decision, 'include'); assert.equal(saved.history[1].decidedBy, owner.uid);
  await assert.rejects(saveSaleReview(store.db, input, owner, lines, 0), /اتغيرت/);
  store.rows.set('kpi_cycle/' + cycle, { state: 'closing' });
  await assert.rejects(saveSaleReview(store.db, input, owner, lines), /جارٍ قفل/);

  const inputs: ScorecardInput = { workingDays: 26, approvedLeaveDays: 0, absenceDays: 0, pmTargetPerDay: 2, collected: 200, pmCopies: 0, prAgreements: 0, prContacts: 0, crossSell: 0, firstReplyMeanSec: 80, activeMinutes: 7800, customers: 1, boughtCustomers: 1 };
  const payrollInput = { workingDays: 26, collected: 200, totalCollected: 200, adSpend: 10, refunds: 0, score: scorecard(inputs).score, lateStartMinutes: 0, replyDelayMinutes: 0, targetActive: 7800, activeMinutes: 7800, presentDays: 26, absenceDays: 0, manualNet: 0 };
  const snapshot = { cycle, uid, inputs, policyDictionary: KPI_DICTIONARY, sales: own, payrollInput, payroll: payrollV4(payrollInput), kpi: scorecard(inputs) };
  store.rows.set('kpi_cycle/' + cycle, { state: 'open', saleReviewRevision: 2 });
  store.rows.set('users/' + uid, { payrollPolicyVersion: 4 });
  await assert.rejects(approveStatement(store.db, { cycleKey: cycle, uid, versionId: 'stale-review' }, owner, { ...snapshot, saleReviewRevision: 1 }), /قرارات المبيعات اتغيرت/);
  const immutable = JSON.stringify(snapshot);
  const changed = applyStatementSaleReviews(snapshot, lines, reviews);
  assert.equal(changed.inputs.collected, 700); assert.equal(changed.payrollInput.totalCollected, 700);
  assert.equal(JSON.stringify(snapshot), immutable, 'Review never mutates frozen evidence');
  assert.equal(applyStatementSaleReviews({ ...snapshot, payrollInput: undefined }, lines, reviews).saleReviewUnavailable, true, 'Old snapshots stay readable');
  const legacySnapshot = { ...snapshot, sales: [legacyLine] };
  assert.equal(applyStatementSaleReviews(legacySnapshot, [legacyReviewed[0]], []).inputs.collected, 200);
  const cyclePath = 'kpi_cycle/' + cycle;
  store.rows.set(cyclePath, { state: 'closed', versionId: 'frozen' });
  store.rows.set(cyclePath + '/versions/frozen', { moderators: [{ uid, payrollPolicyVersion: 4 }], unattributedSaleLines: lines.filter(l => l.uid !== uid) });
  store.rows.set(cyclePath + '/versions/frozen/employees/' + uid, { statement: snapshot });
  await saveSaleReview(store.db, input, owner, [], 999, true); // Frozen lines, never live data.
  await assert.rejects(approveStatement(store.db, { cycleKey: cycle, uid, versionId: 'blocked' }, owner, snapshot), /فيه 2 بيعة/);
  for (const line of own.filter(l => l.flags.length && l.id !== 't1')) await saveSaleReview(store.db, { ...input, id: line.id, decision: 'exclude' }, owner);
  await approveStatement(store.db, { cycleKey: cycle, uid, versionId: 'approved' }, owner, { ...snapshot, payroll: { finalSalary: 999999 } });
  const approved = store.rows.get('payroll_statements/' + cycle + '__' + uid)!;
  assert.equal(approved.snapshot.inputs.collected, 700);
  assert.equal(approved.snapshot.payroll.commission, changed.payroll.commission, 'Approval computes frozen lines plus current decisions');
  assert.deepEqual(approved.snapshot.sales[0].related, own[0].related, 'Frozen approval preserves partner evidence');
  assert.equal(JSON.stringify(store.rows.get(cyclePath + '/versions/frozen/employees/' + uid)!.statement), immutable);
  await assert.rejects(saveSaleReview(store.db, { ...input, decision: 'exclude' }, owner, lines), /الكشف معتمد/);
  const legacyStore = new Store();
  legacyStore.rows.set(cyclePath, { state: 'closed', versionId: 'frozen' });
  legacyStore.rows.set(cyclePath + '/versions/frozen', { moderators: [{ uid, payrollPolicyVersion: 4 }] });
  legacyStore.rows.set(cyclePath + '/versions/frozen/employees/' + uid, { statement: legacySnapshot });
  await assert.rejects(saveSaleReview(legacyStore.db, { ...input, id: legacyLine.id }, owner, []), /ليست مشكوكًا فيها/);
  await approveStatement(legacyStore.db, { cycleKey: cycle, uid, versionId: 'legacy-approved' }, owner, legacySnapshot);
  assert.deepEqual(legacyStore.rows.get('payroll_statements/' + cycle + '__' + uid)!.snapshot.sales[0].flags, []);
  // Page DI exercises the saved row directly, including lazy DataTable callbacks.
  const pageFile = 'src/app/dashboard/kpi/statement/page.tsx';
  const pageCode = ts.transpileModule(readFileSync(pageFile, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const pageModule = { exports: {} as { default: () => any } };
  const states: unknown[] = ['closed', [], false, '', cycle, uid, [], [], { ...legacySnapshot, manual: {}, settings: {}, sources: {} }, {}, '', false, {}];
  let stateIndex = 0;
  const jsx = (type: any, props: any) => ({ type, props });
  const pageRequire = (name: string) => {
    if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'Fragment' };
    if (name === 'react') return { useState: () => [states[stateIndex++], () => {}], useEffect: () => {} };
    if (name === '@/firebase') return { useUser: () => ({ user: owner }) };
    if (name === '@/lib/access/capabilities') return { can: () => true };
    if (name === '@/lib/kpi/cycle') return { cycleBounds };
    if (name === '@/lib/kpi/statement-money') return { SALE_FLAG_LABELS };
    return new Proxy({ fmtMoney, fmtNumber, fmtDate }, { get: (target, key) => target[key as keyof typeof target] ?? key });
  };
  new Script('(function(require, module, exports) {' + pageCode + '\n})', { filename: pageFile }).runInThisContext()(pageRequire, pageModule, pageModule.exports);
  const elements: any[] = [];
  const visit = (node: any): void => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node?.props) return;
    elements.push(node); visit(node.props.children);
  };
  visit(pageModule.exports.default());
  const salesTable = elements.find(node => node.type === 'DataTable' && node.props.data === legacySnapshot.sales).props;
  assert.equal(salesTable.rowClassName(legacyLine), '');
  const cells = salesTable.columns.map((column: any) => column.cell({ ...legacyLine, counted: undefined }));
  assert.equal(cells[4].props.children[0].props.label, '—'); assert.equal(cells[4].props.children[0].props.variant, 'default');
  visit(cells);
  assert.ok(elements.some(node => node.props.children === 'محسوبة تلقائيًا'));
  assert.equal(elements.find(node => node.props.children === 'اعتماد نسخة الكشف').props.disabled, false);
  const screenStatement = { ...snapshot, manual: {}, settings: {}, payroll: { ...snapshot.payroll, lateMinutes: 1234, finalSalary: 4567.89 },
    sources: { adSpend: 'salaries/2026-10.advertisingCost (accounting month as-is; inaugural cycle exception)',
      refunds: 'refunds.appliesToCycle (voided excluded); approved previous sales deduct from whole salary',
      orders: 'payments[].verifiedAt', activeMinutes: 'kpi_daily; pre-presence days from replies only' },
    sales: [{ ...own[0], related: [...(own[0].related ?? []), { kind: 'task', id: 'unknown', uid: 'unknown-uid', date: at, amount: 100 }] }] };
  states[6] = [{ uid, name: 'الموظفة الأولى' }]; states[8] = screenStatement;
  const renderScreen = () => {
    stateIndex = 0; elements.length = 0;
    visit(pageModule.exports.default());
    const table = elements.find(node => node.type === 'DataTable' && node.props.data === screenStatement.sales).props;
    visit(table.columns.map((column: any) => column.cell(screenStatement.sales[0])));
  };
  const textOf = (node: any): string => Array.isArray(node) ? node.map(textOf).join('') : node?.props ? textOf(node.props.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : '';
  const evidenceBefore = JSON.stringify(screenStatement);
  renderScreen();
  const screenText = elements.map(textOf).join('\n');
  assert.ok(screenText.includes('مكررة مع: orders/o1 — طلب — ' + fmtDate(new Date(at).toISOString()) + ' — ' + fmtMoney(500)));
  assert.ok(screenText.includes('مكررة مع: tasks/t2 — الموظفة الأولى — '));
  assert.ok(screenText.includes('مكررة مع: tasks/unknown — unknown-uid — '));
  assert.ok(screenText.includes('قيمة يوم العمل: ' + fmtMoney(screenStatement.payroll.dayValue)));
  assert.ok(screenText.includes('دقائق التأخير: 1,234'));
  assert.ok(screenText.includes('أيام خصم الوقت: ' + fmtNumber(screenStatement.payroll.timeDeductionDays)));
  assert.ok(screenText.includes('المرتب النهائي: ' + fmtMoney(4567.89)));
  for (const key of Object.keys(screenStatement.payroll)) assert.ok(!screenText.includes(key + ':'), 'No raw payroll key: ' + key);
  assert.ok(!screenText.includes('ناقص:') && !screenText.includes('true') && !screenText.includes('missing'));
  assert.ok(screenText.includes('مصادر الأرقام') && screenText.includes('تكلفة الإعلانات من محاسبة شهر بداية الدورة'));
  assert.ok(screenText.includes('salaries/2026-10.advertisingCost') && screenText.includes('refunds.appliesToCycle') && screenText.includes('payments[].verifiedAt') && screenText.includes('kpi_daily'));
  assert.ok(!screenText.includes('accounting month') && !screenText.includes('voided excluded') && !screenText.includes('pre-presence'));
  assert.ok(elements.some(node => node.props.className === 'text-xs text-muted' && textOf(node) === 'salaries/2026-10.advertisingCost'));
  assert.equal(elements.filter(node => node.props.className === 'grid gap-x-4 gap-y-1 md:grid-cols-2').length, 2);
  const noteInput = elements.find(node => node.type === 'Input' && node.props.maxLength === 1000);
  assert.equal(noteInput.props.placeholder, 'ملاحظة (اختياري)');
  assert.equal(noteInput.props['aria-label'], 'ملاحظة قرار البيعة (اختياري)');
  assert.equal(JSON.stringify(screenStatement), evidenceBefore, 'Display does not change payroll values or saved evidence');
  states[8] = { ...screenStatement, payroll: { ...screenStatement.payroll, missing: ['adSpend', 'refunds', 'score', 'totalCollected', 'unmapped'], finalSalary: 'missing' } };
  renderScreen();
  const incompleteText = elements.map(textOf).join('\n');
  assert.ok(incompleteText.includes('ناقص: تكلفة الإعلانات، المرتجعات، درجة المؤشرات، إجمالي تحصيل الفريق، unmapped'));
  assert.ok(incompleteText.includes('المرتب النهائي: غير مكتمل'));
  const route = readFileSync('src/app/api/kpi/sale-reviews/route.ts', 'utf8');
  assert.ok(route.includes("requireCapability(req, 'kpi.statement.approve')"));
  assert.ok(route.includes("owner.role !== 'admin'"));
  console.log('Sale review evidence, token-only identity, append-only decisions, frozen approvals and fences passed');
}
void main().catch(e => { console.error(e); process.exitCode = 1; });
