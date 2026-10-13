import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyTodayPresence } from '../moderators/presence-classify';
import { aggregateToday, feminineOrdinal, forecastCollected, rankScores, rankTodayStatements, todayMetrics } from '../kpi/today-aggregations';
import { loadToday, todayLiveSources } from '../kpi/server/today-sources';
import { createTodayHandler } from '../kpi/server/today-api';
import { cycleKeyFor, workingDays } from '../kpi/cycle';
import { businessStartOfDayMsForYmd } from '../tz';
import { statementCollected } from '../kpi/statement-money';
import type { Operator } from '../api-auth';

async function main() {
  const today = '2026-10-10';
  const start = businessStartOfDayMsForYmd(today);
  const now = start + 12 * 3600000;
  const row = { lastHeartbeatMs: now - 1000, tabVisible: true, isOnWhatsappPage: true, isOnScheduledShift: false };
  for (const scheduled of [false, true]) {
    const r = { ...row, isOnScheduledShift: scheduled };
    assert.equal(classifyTodayPresence(r, now), 'online');
    assert.equal(classifyTodayPresence({ ...r, isOnWhatsappPage: false }, now), 'idle');
    assert.equal(classifyTodayPresence({ ...r, tabVisible: false }, now), 'away');
    assert.equal(classifyTodayPresence({ ...r, lastHeartbeatMs: now - 330000 }, now), 'away');
    assert.equal(classifyTodayPresence({ ...r, lastHeartbeatMs: now - 360001 }, now), scheduled ? 'absent' : 'offline');
    assert.equal(classifyTodayPresence({ ...r, lastHeartbeatMs: 0 }, now), scheduled ? 'absent' : 'offline');
  }
  const days = [
    { uid: 'me', ymd: today, firstReplies: { count: 2, sumSec: 90 }, customers: ['one', 'two'], activeMinutes: 23, lateStartMinutes: 7 },
    { uid: 'colleague-alpha', ymd: today, firstReplies: { count: 1, sumSec: 9876 }, customers: ['secret'], activeMinutes: 987, lateStartMinutes: 0,
      activeIntervals: [{ s: start, e: start + 60000 }] },
    { uid: 'colleague-beta', ymd: today, firstReplies: { count: 0, sumSec: 0 }, customers: [], activeMinutes: 0, lateStartMinutes: 0 },
    { uid: 'me', ymd: '2026-10-09', firstReplies: { count: 100, sumSec: 100000 }, customers: ['yesterday'], activeMinutes: 100, lateStartMinutes: 20 },
  ];
  assert.deepEqual(todayMetrics([days[0]]), { firstReplyMeanSec: 45, customers: 2, activeMinutes: 23, lateStartMinutes: 7 });
  assert.equal(todayMetrics([{ ...days[0], firstReplies: { count: 0, sumSec: 0 } }]).firstReplyMeanSec, null);
  assert.equal(todayMetrics([days[0], { ...days[0], customers: ['two', 'three'] }]).customers, 3);
  assert.equal(forecastCollected(100, 3, 10), 333);
  assert.equal(forecastCollected(100, 0, 10), null);
  assert.equal(forecastCollected(null, 3, 10), null);
  assert.deepEqual(Array.from({ length: 10 }, (_, i) => feminineOrdinal(i + 1)),
    ['الأولى', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة', 'السادسة', 'السابعة', 'الثامنة', 'التاسعة', 'العاشرة']);
  assert.equal(feminineOrdinal(11), '11');
  const people = [
    { ...row, uid: 'me', name: 'أنا' },
    { ...row, uid: 'colleague-alpha', name: 'اسم زميلة سري ألفا', tabVisible: false },
    { ...row, uid: 'colleague-beta', name: 'اسم زميلة سري بيتا', lastHeartbeatMs: 0, isOnScheduledShift: true },
    { ...row, uid: 'idle-user', name: 'خاملة', isOnWhatsappPage: false },
    { ...row, uid: 'offline-user', name: 'خارج الشيفت', lastHeartbeatMs: 0 },
  ];
  const statements = [
    { uid: 'me', name: 'أنا', score: 17 },
    { uid: 'colleague-alpha', name: 'اسم زميلة سري ألفا', score: 9011 },
    { uid: 'colleague-beta', name: 'اسم زميلة سري بيتا', score: 9022 },
    { uid: 'unscored', name: 'من غير تقييم', score: null },
  ];
  assert.deepEqual(rankTodayStatements(statements).map(s => s.uid), ['colleague-beta', 'colleague-alpha', 'me', 'unscored']);
  // Ties share a rank (competition ranking); no score → no rank.
  assert.deepEqual(rankScores(rankTodayStatements([{ uid: 'a', score: 10 }, { uid: 'b', score: 10 }, { uid: 'c', score: 5 }, { uid: 'd', score: null }])), [1, 1, 3, null]);
  const base = { now, dailyComplete: true, days, people, statements, waiting: 2, oldestMs: now - 60000,
    online: 5, aiWaiting: 8, collectedToday: 123, cycleCollected: 123, scores: [17, 9011, 9022],
    salesByUid: { me: 123, 'colleague-alpha': 65432, 'colleague-beta': 76543 },
    decisions: [{ label: 'مراجعة سرية', count: 65432, href: '/dashboard/orders' }], openTasks: 2, pendingSwaps: 1 };
  const team = aggregateToday({ ...base, scope: 'team' });
  assert.deepEqual(team.team?.people.map(p => p.status), ['absent', 'idle', 'away', 'online']);
  assert.deepEqual(team.team?.strip.find(s => s.uid === 'me'), { uid: 'me', name: 'أنا', firstReplyMeanSec: 45, customers: 2, activeMinutes: 23, lateStartMinutes: 7, sales: 123 });
  const cycle = cycleKeyFor(now);
  assert.equal(team.team?.todayTarget, team.cycle.target / workingDays(cycle));
  // Forecast uses finished working days only (the inaugural cycle began 1 Oct): all 123 came in today → pace 0 so far.
  assert.equal(team.cycle.forecast, forecastCollected(0, workingDays(cycle, ['friday'], '2026-10-09'), workingDays(cycle)));
  assert.equal(team.cycle.forecast, 0);
  assert.equal(aggregateToday({ ...base, scope: 'team', now: now + 2 * 86400000, cycleCollected: 1000, collectedToday: 100 }).cycle.forecast,
    forecastCollected(900, workingDays(cycle, ['friday'], '2026-10-11'), workingDays(cycle)));
  const personal = aggregateToday({ ...base, scope: 'personal', viewerUid: 'me' });
  assert.deepEqual(personal.personal?.rank, { rank: 3, total: 3 });
  assert.equal(personal.cycle.score, 17);
  assert.equal(personal.firstReplyMeanSec, 45);
  assert.equal(personal.heatmap.flatMap(r => r.hours).reduce((s, n) => s + n, 0), 0);
  function assertPrivate(payload: unknown) {
    const json = JSON.stringify(payload);
    for (const forbidden of ['colleague-alpha', 'colleague-beta', 'اسم زميلة سري ألفا', 'اسم زميلة سري بيتا', '9011', '9022', '65432', '76543', 'unscored', 'من غير تقييم']) {
      assert.ok(!json.includes(forbidden), 'personal payload leaked ' + forbidden);
    }
  }
  assertPrivate(personal);
  assert.ok(!('team' in personal));
  assert.deepEqual(personal.decisions, []);

  // DI queries record bounds and have no writes. Personal daily input is deliberately broader
  // than its uid query, proving the payload projection protects against a broad source too.
  const taskData = [
    { moderatorId: 'me', createdAt: start + 1000, financialPaid: 123, status: 'new', dueDate: start + 2000 },
    { moderatorId: 'colleague-alpha', createdAt: start + 1000, financialPaid: 65432, status: 'in_progress' },
    { moderatorId: 'colleague-beta', createdAt: start + 1000, financialPaid: 76543, status: 'new' },
    { moderatorId: 'me', createdAt: start + 1000, financialPaid: 0, status: 'revision', dueDate: start - 1000 },
    { moderatorId: 'me', createdAt: start + 1000, financialPaid: 0, status: 'completed', dueDate: start + 2000 },
    { moderatorId: 'me', createdAt: start + 1000, financialPaid: 0, status: 'new', dueDate: start + 86400000 + 2000 },
  ];
  type Data = Record<string, any>;
  const data: Record<string, Data[]> = {
    kpi_daily: days,
    payroll_statements: statements.map(s => ({ uid: s.uid, cycleKey: cycle, snapshot: { name: s.name, kpi: { score: s.score }, sales: [{ secret: 65432 }] } })),
    tasks: taskData,
    orders: [
      { status: 'ordered', createdAt: start, updatedAt: start, closerUid: 'me', payments: [] },
      { status: 'returned', createdAt: start, updatedAt: start, payments: [] },
      { status: 'returned', createdAt: businessStartOfDayMsForYmd('2026-09-01'), updatedAt: start, payments: [] },
    ],
    shift_swaps: [{ colleagueUid: 'me', status: 'pending' }, { colleagueUid: 'colleague-alpha', status: 'pending' }, { colleagueUid: 'me', status: 'accepted' }],
  };
  type Read = { collection: string; filters: unknown[][]; limit?: number; order: unknown[][]; count?: boolean };
  const reads: Read[] = [];
  const failures = new Set<string>();
  const countFailures = new Set<string>();
  let failOldest = false;
  let stripOverflow = false;
  function query(state: Read, after = -1) {
    const make = (filters = state.filters, order = state.order, limit = state.limit) => query({ ...state, filters, order, limit }, after);
    const value = (v: any) => v instanceof Date ? v.getTime() : typeof v?.toMillis === 'function' ? v.toMillis() : v;
    const results = () => (data[state.collection] ?? []).filter(d => state.filters.every(([field, op, expected]) => {
      if (typeof field !== 'string' || state.collection === 'kpi_daily' && field === 'uid') return true;
      const actual = value(d[field]), wanted = value(expected);
      return op === '==' ? actual === wanted : op === '>=' ? actual >= wanted : op === '<=' ? actual <= wanted
        : op === '<' ? actual < wanted : op === 'not-in' ? actual != null && !(wanted as unknown[]).includes(actual) : op === 'in' ? (wanted as unknown[]).includes(actual) : true;
    }));
    const record = (count = false) => {
      const source = state.filters.some(f => f[0] === 'lastMessageAt' && f[1] === '<') ? 'olderWaiting'
        : state.filters.some(f => f[0] === 'assignedModerator' && f[2] === null) ? 'unassigned'
        : state.filters.some(f => f[0] === 'assignedToAi' && f[2] === true) ? 'aiWaiting' : 'waiting';
      if (failures.has(state.collection) || count && countFailures.has(source)
        || failOldest && !count && state.collection.endsWith('conversations')) throw new Error('expected source failure');
      reads.push({ ...state, count });
    };
    return {
      startAfter: (doc: { id: string }) => query(state, Number(doc.id)),
      where: (...filter: unknown[]) => make([...state.filters, filter]),
      orderBy: (...order: unknown[]) => make(state.filters, [...state.order, order]),
      limit: (limit: number) => make(state.filters, state.order, limit),
      // Live listener for the shared Today sources: the whole (limited) result arrives as 'added'.
      onSnapshot: (next: (snap: unknown) => void) => {
        const rows = results().slice(0, state.limit ?? Infinity);
        next({ docChanges: () => rows.map((d, i) => ({ type: 'added', doc: { id: String(i), data: () => d } })) });
        return () => {};
      },
      count: () => ({ get: async () => { record(true); return { data: () => ({ count: results().length }) }; } }),
      aggregate: () => ({ get: async () => { record(true); return { data: () => ({ paid: results().reduce((sum, d) => sum + (d.financialPaid ?? 0), 0) }) }; } }),
      doc: () => ({ get: async () => { record(); return { exists: false }; } }),
      get: async () => {
        record(); assert.ok(state.limit, 'unbounded document query');
        const strip = state.collection === 'tasks' && !state.filters.some(f => f[0] === 'moderatorId' || f[0] === 'status');
        const ordered = results();
        if (state.order[0]?.[0] === 'lastMessageAt') ordered.sort((a, b) => value(a.lastMessageAt) - value(b.lastMessageAt));
        const rows = strip && stripOverflow ? Array.from({ length: Math.min(state.limit!, 20001 - after - 1) }, () => taskData[0]) : ordered.slice(after + 1, after + 1 + state.limit!);
        return { size: rows.length, docs: rows.map((d, i) => ({ id: String(after + i + 1), data: () => d })) };
      },
    };
  }
  const db = { collection: (collection: string) => query({ collection, filters: [], order: [] }) };
  let snapshotCalls = 0;
  const deps = { snapshot: async () => { snapshotCalls++; return { rows: people.map(p => ({ ...p, email: '', role: 'moderator', currentPage: '', scheduledShift: null,
    activeConversationId: null, sessionStartedMs: 0 })), generatedAt: now }; } };
  const viewer: Operator = { uid: 'me', name: 'أنا', role: 'moderator' };
  const own = await loadToday(db as never, viewer, now, deps);
  assertPrivate(own);
  assert.equal(snapshotCalls, 0, 'personal must not load live colleagues');
  assert.equal(own.collectedToday, 123);
  assert.equal(own.personal?.openTasks, 2);
  assert.equal(own.personal?.pendingSwaps, 1);
  assert.deepEqual(own.personal?.today, todayMetrics([days[0]]));
  assert.deepEqual(own.personal?.rank, { rank: 3, total: 3 });
  assert.ok(!reads.find(r => r.collection === 'payroll_statements')?.filters.some(f => f[0] === 'uid'));
  assert.ok(reads.find(r => r.collection === 'tasks' && r.count)?.filters.some(f => f[0] === 'dueDate' && f[1] === '<=' && valueDate(f[2]) === businessStartOfDayMsForYmd('2026-10-11') - 1));
  reads.length = 0;
  const admin: Operator = { uid: 'owner', name: 'المالك', role: 'admin' };
  const loadedTeam = await loadToday(db as never, admin, now, deps);
  assert.equal(snapshotCalls, 1);
  assert.equal(loadedTeam.team?.strip.find(s => s.uid === 'me')?.sales, own.collectedToday);
  assert.equal(loadedTeam.decisions.find(d => d.label === 'طلبات مستنية تأكيد')?.count, 1);
  assert.equal(loadedTeam.decisions.find(d => d.label === 'مرتجعات الدورة')?.count, 1);
  const stripReads = reads.filter(r => r.collection === 'tasks' && !r.count && !r.filters.some(f => f[0] === 'moderatorId' || f[0] === 'status' || f[0] === 'clientPhone'));
  assert.equal(stripReads.length, 1);
  assert.equal(stripReads[0].limit, 500);
  assert.equal(reads.filter(r => r.collection === 'orders' && !r.count).length, 1, 'orders must be reused by strip');
  // Production wiring: shared live listeners must render exactly what direct reads render.
  const live = todayLiveSources(db as never);
  reads.length = 0;
  assert.deepEqual(await loadToday(db as never, viewer, now, { ...deps, live }), own, 'live sources = direct reads (personal)');
  assert.deepEqual(await loadToday(db as never, admin, now, { ...deps, live }), loadedTeam, 'live sources = direct reads (team)');
  assert.ok(!reads.some(r => !r.count && ['tasks', 'orders', 'kpi_sale_reviews', 'payroll_statements'].includes(r.collection)
    && !r.filters.some(f => f[0] === 'moderatorId' || f[0] === 'status')), 'live path must not re-read the cycle per request');
  assert.ok(!reads.some(r => r.collection === 'kpi_daily' && !r.filters.some(f => f[0] === 'uid')), 'team daily comes from the live window');
  stripOverflow = true;
  const capped = await loadToday(db as never, admin, now, deps);
  assert.ok(capped.team?.strip.every(s => s.sales === null));
  assert.equal(capped.sources.strip.available, false);
  stripOverflow = false;
  const savedVolume = { tasks: data.tasks, orders: data.orders, daily: data.kpi_daily, cards: data.payroll_statements };
  try {
    data.tasks = Array.from({ length: 501 }, () => ({ moderatorId: 'me', createdAt: start + 1000, financialPaid: 1 }));
    data.orders = Array.from({ length: 501 }, () => ({ closerUid: 'me', updatedAt: start, payments: [{ verified: true, verifiedAt: start, amount: 2 }] }));
    data.kpi_daily = Array.from({ length: 350 }, (_, i) => ({ ...days[0], uid: 'staff' + i }));
    data.payroll_statements = Array.from({ length: 50 }, (_, i) => ({ uid: 'staff' + i, cycleKey: cycle, snapshot: { kpi: { score: 70 } } }));
    const volume = await loadToday(db as never, viewer, now, deps);
    assert.equal(volume.cycle.collected, 1503, '501 tasks and orders paginate without losing money');
    assert.equal(volume.sources.daily.available, true, '50 staff × 7 days fits the weekly read');
    assert.equal(volume.sources.rank.available, true, '50 historical accounts fit ranking');
    data.tasks[0].payment1Urls = ['receipt']; data.tasks[0].linkedSmsPaymentId = 'bank';
    assert.equal((await loadToday(db as never, viewer, now, deps)).cycle.collected, 1503, 'Receipt plus linked SMS is a normal verified payment');
    data.tasks[0].financialTotal = 0.5;
    assert.equal((await loadToday(db as never, viewer, now, deps)).cycle.collected, 1502, 'Payment exceeding task total waits for review');
    data.kpi_sale_reviews = [{ cycleKey: cycle, uid: 'me', kind: 'task', id: '0', decision: 'include' }];
    assert.equal((await loadToday(db as never, viewer, now, deps)).cycle.collected, 1503, 'Owner confirmation restores exactly one sale');
  } finally {
    data.tasks = savedVolume.tasks; data.orders = savedVolume.orders; data.kpi_daily = savedVolume.daily; data.payroll_statements = savedVolume.cards; data.kpi_sale_reviews = [];
  }
  const denied = await loadToday(db as never, { ...admin, access: { role: 'admin', revokes: ['orders.manageStatus'] } }, now, deps);
  assert.ok(!denied.decisions.some(d => d.href === '/dashboard/orders'));

  // Identical statement basis: verified orders, cancelled tasks and cross-owner duplicates.
  const rows = (data: Data[]) => ({ docs: data.map((d, i) => ({ id: String(i), data: () => d })) });
  const tasks = rows([{ createdAt: start + 1000, moderatorId: 'me', clientPhone: '01000000000', financialPaid: 500 },
    { createdAt: start, moderatorId: 'me', status: 'cancelled', financialPaid: 700 },
    { createdAt: start, moderatorId: 'me', financialPaid: 123 }]);
  const orders = rows([{ closerUid: 'colleague-alpha', customer: { phone: '+201000000000' }, payments: [{ verified: true, verifiedAt: start, amount: 500 }] }]);
  const bounds = { startMs: start, endMs: start + 86400000 };
  assert.equal(statementCollected(tasks, orders, bounds, 'me'), 123);
  assert.equal(statementCollected(tasks, orders, bounds, 'colleague-alpha'), 0);

  const windowStart = now - 86400000;
  data.whatsapp_conversations = [
    { status: 'active', lastMessageDirection: 'inbound', assignedModerator: 'me', assignedToAi: false, lastMessageAt: windowStart },
    { status: 'active', lastMessageDirection: 'inbound', assignedModerator: 'me', assignedToAi: false, lastMessageAt: windowStart - 1 },
    { status: 'active', lastMessageDirection: 'inbound', assignedModerator: 'colleague-alpha', assignedToAi: false, lastMessageAt: windowStart - 2 },
    { status: 'active', lastMessageDirection: 'inbound', assignedModerator: null, assignedToAi: false, lastMessageAt: now },
    { status: 'active', lastMessageDirection: 'inbound', assignedModerator: 'me', assignedToAi: true, lastMessageAt: now },
    { status: 'closed', lastMessageDirection: 'inbound', assignedModerator: 'me', assignedToAi: false, lastMessageAt: windowStart - 3 },
    { status: 'active', lastMessageDirection: 'outbound', assignedModerator: 'me', assignedToAi: false, lastMessageAt: windowStart - 4 },
  ];
  const waitingTeam = await loadToday(db as never, admin, now, deps);
  assert.deepEqual([waitingTeam.waiting, waitingTeam.olderWaiting, waitingTeam.unassigned, waitingTeam.aiWaiting], [1, 2, 1, 1]);
  const waitingOwn = await loadToday(db as never, viewer, now, deps);
  assert.deepEqual([waitingOwn.waiting, waitingOwn.olderWaiting, waitingOwn.unassigned, waitingOwn.aiWaiting], [1, 1, null, null]);
  assert.equal(waitingTeam.oldestWaitSec, (now - windowStart + 2) / 1000);
  assert.equal(waitingOwn.oldestWaitSec, (now - windowStart + 1) / 1000);
  const savedWaiting = data.whatsapp_conversations;
  const oldestAt = windowStart - 3 * 86400000;
  data.whatsapp_conversations = [
    { ...savedWaiting[0], lastMessageAt: now - 16 * 3600000 },
    ...Array.from({ length: 321 }, (_, i) => ({ ...savedWaiting[0], lastMessageAt: oldestAt - i * 1000 })),
  ];
  reads.length = 0;
  const backlog = await loadToday(db as never, admin, now, deps);
  assert.equal(backlog.olderWaiting, 321);
  assert.equal(backlog.oldestWaitSec, (now - oldestAt) / 1000 + 320);
  const indexes = JSON.parse(readFileSync('firestore.indexes.json', 'utf8')).indexes as { collectionGroup: string; queryScope: string; fields: { fieldPath: string; order: string }[] }[];
  const assertOldestQueries = (older: boolean, personal: boolean) => {
    const queries = reads.filter(r => r.collection.endsWith('conversations') && !r.count);
    assert.equal(queries.length, 4);
    for (const q of queries) {
      assert.equal(q.limit, 1);
      assert.deepEqual(q.order, [['lastMessageAt', 'asc']]);
      assert.ok(q.filters.some(f => f[0] === 'lastMessageAt' && f[1] === (older && q.collection === 'whatsapp_conversations' ? '<' : '>=') && (f[2] as { toMillis(): number }).toMillis() === windowStart));
      assert.ok(q.filters.some(f => f[0] === 'status' && f[2] === 'active'));
      assert.ok(q.filters.some(f => f[0] === 'lastMessageDirection' && f[2] === 'inbound'));
      assert.ok(q.filters.some(f => f[0] === 'assignedToAi' && f[2] === false));
      assert.ok(q.filters.some(f => f[0] === 'assignedModerator' && f[1] === (personal ? '==' : 'not-in')));
      const fields = ['status', 'lastMessageDirection', 'assignedToAi', ...(personal ? ['assignedModerator', 'lastMessageAt'] : ['lastMessageAt', 'assignedModerator'])];
      assert.ok(indexes.some(index => index.collectionGroup === q.collection && index.queryScope === 'COLLECTION'
        && JSON.stringify(index.fields.map(f => f.fieldPath)) === JSON.stringify(fields) && index.fields.every(f => f.order === 'ASCENDING')), 'oldest query must have a matching index: ' + q.collection);
    }
  };
  assertOldestQueries(true, false);
  reads.length = 0;
  assert.equal((await loadToday(db as never, viewer, now, deps)).oldestWaitSec, backlog.oldestWaitSec);
  assertOldestQueries(true, true);
  data.whatsapp_conversations = [savedWaiting[0]];
  reads.length = 0;
  assert.equal((await loadToday(db as never, viewer, now, deps)).oldestWaitSec, 86400, 'window boundary uses the recent family');
  assertOldestQueries(false, true);
  data.whatsapp_conversations = savedWaiting;
  const savedError = console.error;
  console.error = () => {};
  try {
    failOldest = true;
    const oldestFailure = await loadToday(db as never, admin, now, deps);
    assert.equal(oldestFailure.oldestWaitSec, null);
    assert.deepEqual(oldestFailure.sources.oldest, { available: false, reason: 'source_failed' });
    assert.equal(oldestFailure.sources.waiting.available, true);
    assert.equal(oldestFailure.sources.olderWaiting.available, true);
    failOldest = false;
    for (const source of ['olderWaiting', 'unassigned', 'aiWaiting']) {
      countFailures.add(source);
      const isolated = await loadToday(db as never, admin, now, deps);
      assert.equal(isolated.sources[source].available, false);
      if (source === 'olderWaiting') assert.equal(isolated.sources.oldest.available, false, 'unknown older count must not display a recent-only oldest');
      for (const other of ['waiting', 'olderWaiting', 'unassigned', 'aiWaiting'].filter(s => s !== source))
        assert.equal(isolated.sources[other].available, true);
      countFailures.clear();
    }
    failures.add('shift_swaps');
    const partial = await loadToday(db as never, viewer, now, deps);
    assert.equal(partial.sources.pendingSwaps.available, false);
    assert.equal(partial.sources.openTasks.available, true);
    assert.equal(partial.sources.daily.available, true);
    failures.clear();
    failures.add('tasks');
    const stripFailure = await loadToday(db as never, admin, now, deps);
    assert.equal(stripFailure.sources.strip.available, false);
    assert.equal(stripFailure.sources.people.available, true);
    failures.clear();
    failures.add('orders');
    const decisionsFailure = await loadToday(db as never, admin, now, deps);
    assert.ok(decisionsFailure.decisions.filter(d => d.href === '/dashboard/orders').every(d => d.availability?.available === false));
    assert.equal(decisionsFailure.sources.strip.available, false);
    assert.equal(decisionsFailure.sources.daily.available, true);
  } finally { console.error = savedError; }
  let calls = 0, operator = admin;
  const handler = createTodayHandler({ authorize: async () => operator, now: () => now, load: async () => { calls++; return loadedTeam; } });
  await handler(new Request('http://localhost/api/today'));
  operator = { ...admin, access: { role: 'admin', revokes: ['orders.manageStatus'] } };
  await handler(new Request('http://localhost/api/today'));
  assert.equal(calls, 2, 'orders.manageStatus must partition the cache');
  console.log('✓ Today §6.4 presence, strip, forecast, ordinals, rank privacy, bounded queries, sales parity and independent sources');
}
function valueDate(v: unknown): number { return (v as Date).getTime(); }
main().catch(error => { console.error(error); process.exitCode = 1; });
