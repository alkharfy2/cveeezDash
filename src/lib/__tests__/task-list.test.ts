import assert from 'node:assert/strict';
import type { Task } from '../types';
import {
  scopeListTasks, filterListTasks, paginateList, taskListSummary,
  toClientRows, filterClientRows, clientListSummary, listDateMs,
  assertListSelectionScope,
} from '../task-list';
import { createTaskListStore, listTaskFromDocument } from '../server/task-list-store';
import type { Firestore } from 'firebase-admin/firestore';

let passed = 0;
function check(name: string, test: () => void) { test(); passed++; console.log(`  ✓ ${name}`); }
const day = 86_400_000;
const start = Date.UTC(2026, 9, 1);
const makeTask = (id: string, fields: Record<string, unknown> = {}) => listTaskFromDocument(id, {
  taskId: `T-${id}`, clientName: 'عميل', clientPhone: '01012345678', clientId: 'customer',
  designerId: 'designer', moderatorId: 'moderator', status: 'new', services: [],
  createdAt: start, taskDate: start, dueDate: start + day,
  financialTotal: 100, financialPaid: 40, financialRemaining: 60, ...fields,
});
const tasks = Array.from({ length: 35 }, (_, i) => makeTask(String(i).padStart(2, '0'), {
  createdAt: start + i * day, status: i % 2 ? 'done' : 'new', clientId: `client-${i % 4}`,
}));

check('late select-all/export results cannot cross filter or account scope; pagination keeps scope', () => {
  const scope = JSON.stringify({ uid: 'staff', filters: { searchQuery: 'old' } });
  assert.doesNotThrow(() => assertListSelectionScope(scope, scope));
  assert.throws(() => assertListSelectionScope(scope, JSON.stringify({ uid: 'staff', filters: { searchQuery: 'new' } })), /التصفية/);
  assert.throws(() => assertListSelectionScope(scope, JSON.stringify({ uid: 'other', filters: { searchQuery: 'old' } })), /التصفية/);
});

check('server pagination returns 12 items and all-match money/counts beyond page 1', () => {
  const matched = filterListTasks(tasks, {}), page = paginateList(matched, 2, 12);
  const summary = taskListSummary(tasks, matched);
  assert.equal(page.items.length, 12); assert.equal(page.totalMatched, 35); assert.equal(page.totalPages, 3);
  assert.equal(summary.stats.total, 35); assert.equal(summary.financialTotals.total, 3500);
  assert.equal(summary.financialTotals.remaining, 2100); assert.equal(summary.filteredSummary.clients, 4);
  assert.deepEqual(page.items.map(task => task.id), matched.slice(12, 24).map(task => task.id));
  assert.equal(paginateList(matched, 99, 12).page, 3);
});
check('scope is applied before summaries and export/select-all candidate sets', () => {
  const mine = makeTask('mine'), other = makeTask('other', { designerId: 'other', clientId: 'other' });
  assert.deepEqual(scopeListTasks([mine, other], { uid: 'designer', role: 'designer' }).map(t => t.id), ['mine']);
  assert.deepEqual(scopeListTasks([mine, other], { uid: 'customer', role: 'client' }).map(t => t.id), ['mine']);
  assert.equal(scopeListTasks([mine, other], { uid: 'boss', role: 'admin' }).length, 2);
  assert.throws(() => scopeListTasks([mine], { uid: 'x', role: 'unknown' }), /forbidden/);
});
check('Arabic job synonyms, notes/services search and archived exclusion survive server filtering', () => {
  const fixtures = [makeTask('eng', { clientJobTitle: 'Civil ENGINEER', notes: 'customer-special-note' }),
    makeTask('ar', { clientJobTitle: 'مُهَنْدِس' }),
    makeTask('service', { services: [{ type: 'خدمة خاصة', language: 'فرنسي', deliveryTime: '24 ساعة' }] }),
    makeTask('archive', { archived: true, clientJobTitle: 'engineer' })];
  assert.deepEqual(filterListTasks(fixtures, { jobTitleFilter: 'مهندس' }).map(t => t.id).sort(), ['ar', 'eng']);
  assert.deepEqual(filterListTasks(fixtures, { searchQuery: 'special-note' }).map(t => t.id), ['eng']);
  assert.deepEqual(filterListTasks(fixtures, { searchQuery: 'فرنسي' }).map(t => t.id), ['service']);
  assert.equal(taskListSummary(fixtures, []).stats.total, 3);
});
check('computed LinkedIn deadline and missing due dates retain date/sort behavior', () => {
  const linkedIn = makeTask('linkedin', { services: [{ type: 'تحسين بروفايل لينكدإن', language: 'عربي', deliveryTime: '72 ساعة' }] });
  const missing = makeTask('missing', { dueDate: null });
  const ordinary = makeTask('ordinary');
  assert.deepEqual(filterListTasks([linkedIn, missing, ordinary], { dateFromMs: start + 9 * day }).map(t => t.id), ['linkedin']);
  assert.deepEqual(filterListTasks([linkedIn, missing, ordinary], { dateToMs: start + 2 * day }).map(t => t.id), ['ordinary']);
  assert.deepEqual(filterListTasks([linkedIn, ordinary], { sortBy: 'due_desc' }).map(t => t.id), ['linkedin', 'ordinary']);
});
check('assignment/status/payment/feedback/unlinked/created filters combine without losing historical matches', () => {
  const fixture = makeTask('match', { priority: 'high', paymentStatus: 'partial', clientFeedback: { rating: 5 },
    createdAt: start + 4 * day });
  const excluded = makeTask('exclude', { linkedSmsPaymentId: 'sms', clientFeedback: { rating: 2 } });
  assert.deepEqual(filterListTasks([fixture, excluded], {
    statusFilter: ['new'], priorityFilter: ['high'], paymentFilter: ['partial'], unlinkedOnly: true,
    designerFilter: 'designer', moderatorFilter: 'moderator', feedbackFilter: 'excellent',
    createdFromMs: start + 3 * day, createdToMs: start + 5 * day,
  }).map(t => t.id), ['match']);
  assert.equal(filterListTasks([makeTask('old', { priority: undefined, paymentStatus: undefined })],
    { priorityFilter: ['medium'], paymentFilter: ['unpaid'] }).length, 1);
});
check('client summary/export candidate set spans pages and excludes cancelled/negative revenue', () => {
  const rows = toClientRows([...tasks, makeTask('cancel', { status: 'cancelled', financialPaid: 500 }),
    makeTask('negative', { financialPaid: -10 })], []);
  assert.equal(paginateList(rows, 1, 20).items.length, 20);
  const summary = clientListSummary(rows);
  assert.equal(summary.total, 37); assert.equal(summary.totalRevenue, 35 * 40);
});
check('client staff-name/payment/amount/date filters and malformed legacy values remain safe', () => {
  const fixtures = [makeTask('match', { clientPhone: 12345, services: undefined, payment1Urls: null, paymentMethod: 'InstaPay', financialTotal: undefined,
    financialPaid: 30, financialRemaining: undefined }), makeTask('other', { moderatorId: 'other', taskDate: start + day })];
  const rows = toClientRows(fixtures, [{ id: 'moderator', uid: 'moderator', name: 'اسم الموظف', role: 'moderator' }]);
  assert.equal(rows[0].clientPhone, '12345'); assert.equal(rows[0].hasPrice, false);
  assert.equal(rows[0].financialRemaining, 0); assert.deepEqual(rows[0].services, []);
  assert.deepEqual(filterClientRows(rows, { searchQuery: '123', moderatorFilter: 'اسم الموظف', paymentMethodFilter: 'instapay',
    maxAmount: '5', dateFromMs: start, dateToMs: start }).map(row => row.taskId), ['match']);
});
check('projection retains displayed/exported/SLA data but omits CV/personnel-private payload', () => {
  const task = makeTask('x', { generatedCV: { secret: true }, clientSkills: 'private CV', designerName: 'Designer',
    clientFeedback: { rating: 5, createdAt: { toMillis: () => start } }, services: [{ type: 'LinkedIn', deliveryTime: '72 ساعة', language: 'عربي' }] });
  assert.equal(task.clientSkills, undefined); assert.equal(task.generatedCV, undefined);
  assert.equal((task as unknown as Record<string, unknown>).designerName, 'Designer');
  assert.equal(task.services[0].deliveryTime, '72 ساعة');
  assert.equal(listDateMs(task.clientFeedback?.createdAt), start);
});

interface Watcher {
  constraints: unknown[][]; receive: (snapshot: unknown) => void; fail: (error: Error) => void; stopped: boolean;
}
const watches: Record<string, Watcher[]> = {};
const fakeDb = {
  collection(name: string) {
    const constraints: unknown[][] = [];
    const query = {
      where(...clause: unknown[]) { constraints.push(clause); return query; },
      onSnapshot(receive: Watcher['receive'], fail: Watcher['fail']) {
        const watcher = { constraints, receive, fail, stopped: false };
        (watches[name] ||= []).push(watcher);
        return () => { watcher.stopped = true; };
      },
    };
    return query;
  },
} as unknown as Firestore;
const change = (id: string, data: Record<string, unknown>, type = 'added') => ({ type, doc: { id, data: () => data } });
const deliver = (watch: Watcher, changes: unknown[]) => watch.receive({ docChanges: () => changes });

async function runWatcherTests() {
  const store = createTaskListStore(fakeDb);
  const first = store.read({ uid: 'boss', role: 'admin' });
  const second = store.read({ uid: 'mod', role: 'moderator' });
  assert.equal(watches.tasks.length, 1); assert.equal(watches.users.length, 1);
  deliver(watches.tasks[0], [change('task', { createdAt: start, clientName: 'before', designerId: 'designer' })]);
  deliver(watches.users[0], [change('mod', { uid: 'mod', role: 'moderator', name: 'Moderator', fixedSalary: 999 })]);
  const [one, two] = await Promise.all([first, second]);
  assert.equal(one.tasks.length, 1); assert.equal(two.tasks.length, 1);
  assert.equal((one.users[0] as unknown as Record<string, unknown>).fixedSalary, undefined);
  passed++; console.log('  ✓ concurrent staff viewers share one tasks/staff listener and private salaries never enter payload');
  deliver(watches.tasks[0], [change('task', { createdAt: start, clientName: 'after' }, 'modified'),
    change('late', { createdAt: start - 100 * day, clientName: 'late-import' })]);
  const updated = await store.read({ uid: 'boss', role: 'admin' });
  assert.equal(updated.tasks.find(t => t.id === 'task')?.clientName, 'after');
  assert.equal(updated.tasks.length, 2); assert.equal(one.tasks[0].clientName, 'before');
  deliver(watches.tasks[0], [change('task', {}, 'removed')]);
  assert.deepEqual((await store.read({ uid: 'boss', role: 'admin' })).tasks.map(t => t.id), ['late']);
  assert.equal(watches.tasks.length, 1);
  passed++; console.log('  ✓ incremental changes include old-date imports, edits and deletion without rescans or mutating prior responses');
  const customerRead = store.read({ uid: 'customer', role: 'client' });
  assert.deepEqual(watches.tasks[1].constraints, [['clientId', '==', 'customer']]);
  deliver(watches.tasks[1], []);
  assert.deepEqual((await customerRead).users, []); assert.equal(watches.users.length, 1);
  const designerRead = store.read({ uid: 'designer', role: 'designer' });
  assert.deepEqual(watches.tasks[2].constraints, [['designerId', '==', 'designer']]);
  deliver(watches.tasks[2], []); await designerRead;
  passed++; console.log('  ✓ client/designer listeners are scoped in the database; clients never subscribe to staff data');
  watches.tasks[0].fail(new Error('connection failed'));
  const recovery = store.read({ uid: 'boss', role: 'admin' });
  assert.equal(watches.tasks.length, 4); deliver(watches.tasks[3], []);
  assert.deepEqual((await recovery).tasks, []);
  store.dispose(); assert.ok(watches.tasks.every(watch => watch.stopped)); assert.ok(watches.users[0].stopped);
  passed++; console.log('  ✓ listener failure restarts from a complete snapshot and dispose releases subscriptions');
}
void runWatcherTests().then(() => console.log(`${passed} task-list checks passed`)).catch(error => { console.error(error); process.exitCode = 1; });
