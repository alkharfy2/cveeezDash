import assert from 'node:assert/strict';
import { NextResponse } from 'next/server';
import { aggregateToday } from '../kpi/today-aggregations';
import { createTodayHandler } from '../kpi/server/today-api';
import { loadToday as loadTodaySources, phoneVariants } from '../kpi/server/today-sources';
import { statementCollected } from '../kpi/statement-money';
import { businessStartOfDayMsForYmd } from '../tz';
import type { Operator } from '../api-auth';

async function main() {
  const now = businessStartOfDayMsForYmd('2026-10-09') + 12 * 3600000;
  const start = businessStartOfDayMsForYmd('2026-10-09') + 3600000;
  const base = { now, scope: 'team' as const, dailyComplete: true, waiting: 3, oldestMs: now - 720000, online: 2, aiWaiting: 4,
    collectedToday: 500, cycleCollected: 200000, scores: [70, 90], decisions: [] };
  const payload = aggregateToday({ ...base, days: [
    { uid: 'a', ymd: '2026-10-09', firstReplies: { count: 1, sumSec: 100 }, activeIntervals: [{ s: start, e: start + 3600000 }, { s: start, e: start + 60000 }] },
    { uid: 'b', ymd: '2026-10-09', firstReplies: { count: 3, sumSec: 60 }, activeIntervals: [{ s: start + 3540000, e: start + 3660000 }] },
    { uid: '_team', ymd: '2026-10-09', firstReplies: { count: 100, sumSec: 50000 } },
  ] });
  assert.equal(payload.firstReplyMeanSec, 40);
  assert.equal(payload.heatmap.length, 7);
  assert.equal(payload.heatmap[6].hours[1], 61);
  assert.equal(payload.heatmap[6].hours[2], 1);
  assert.equal(payload.cycle.progress, 100);
  assert.equal(payload.cycle.score, 80);
  assert.equal(payload.cycle.daysLeft, 31);
  assert.equal(payload.oldestWaitSec, 720);
  assert.equal(aggregateToday({ ...base, days: [], dailyComplete: false }).firstReplyMeanSec, null);
  const rows = (data: Record<string, unknown>[]) => ({ docs: data.map((d, i) => ({ id: String(i), data: () => d })) });
  const tasks = rows([{ createdAt: start, clientPhone: '01000000000', financialPaid: 500, moderatorId: 'a' }]);
  const orders = rows([{ customer: { phone: '+201000000000' }, closerUid: 'b', payments: [{ verified: true, verifiedAt: start, amount: 500 }, { verified: false, verifiedAt: start, amount: 200 }] }]);
  const bounds = { startMs: start - 1, endMs: start + 1 };
  assert.equal(statementCollected(tasks, orders, bounds), 0);
  assert.equal(statementCollected(tasks, orders, bounds, 'a'), 0);
  assert.equal(statementCollected(tasks, orders, bounds, 'b'), 0);

  let clock = now, calls = 0;
  let viewer: Operator = { uid: 'a', role: 'moderator', name: 'a' };
  const handler = createTodayHandler({
    authorize: async () => viewer, now: () => clock,
    load: async v => { calls++; return { ...payload, scope: v.role === 'admin' ? 'team' : 'personal' }; },
  });
  const req = new Request('http://localhost/api/today?uid=someone-else&scope=admin');
  await Promise.all([handler(req), handler(req)]);
  assert.equal(calls, 1);
  viewer = { ...viewer, uid: 'b' }; await handler(req); assert.equal(calls, 2);
  clock += 60000; await handler(req); assert.equal(calls, 3);
  viewer = { uid: 'owner', role: 'admin', name: 'owner' }; await handler(req); assert.equal(calls, 4);
  viewer = { ...viewer, access: { role: 'admin', revokes: ['ledger.view'] } }; await handler(req); assert.equal(calls, 5);
  const denied = createTodayHandler({ authorize: async () => NextResponse.json({}, { status: 403 }), load: async () => { throw new Error('must not load'); } });
  assert.equal((await denied(req)).status, 403);
  let attempts = 0;
  const failing = createTodayHandler({ authorize: async () => viewer, load: async () => { if (++attempts === 1) throw new Error('expected failure'); return payload; } });
  const savedError = console.error; console.error = () => {};
  try { assert.equal((await failing(req)).status, 503); } finally { console.error = savedError; }
  assert.equal((await failing(req)).status, 200);

  // DI fake rejects document scans without limits and has no write or message API.
  const reads: { collection: string; limit?: number; filters: unknown[][]; order: unknown[][]; count?: boolean }[] = [];
  let failCollection: string | undefined;
  let failAll = false;
  const rejectSource = (collection: string) => { if (failAll || collection === failCollection) throw new Error('missing index'); };
  const db = {
    collection(collection: string) {
      const state = { collection, filters: [] as unknown[][], order: [] as unknown[][], limit: undefined as number | undefined };
      const q = {
        where(...args: unknown[]) { state.filters.push(args); return q; },
        orderBy(...args: unknown[]) { state.order.push(args); return q; },
        limit(n: number) { state.limit = n; return q; },
        count() { return { get: async () => { rejectSource(collection); reads.push({ ...state, count: true }); return { data: () => ({ count: 0 }) }; } }; },
        aggregate() { return { get: async () => { rejectSource(collection); reads.push({ ...state, count: true }); return { data: () => ({ n: 0, paid: 0, total: 0, remaining: 0 }) }; } }; },
        doc(id: string) { return { get: async () => { rejectSource(collection); reads.push({ ...state, filters: [['id', id]] }); return { exists: false }; } }; },
        async get() { rejectSource(collection); assert.ok(state.limit, 'unbounded query: ' + collection); reads.push(state); return { docs: [], size: 0 }; },
      };
      return q;
    },
  };
  const loadToday = (database: Parameters<typeof loadTodaySources>[0], operator: Operator, at: number) => loadTodaySources(database, operator, at, {
    snapshot: async () => { if (failAll) throw new Error('snapshot unavailable'); return { rows: [], generatedAt: at }; },
  });
  viewer = { uid: 'me', role: 'moderator', name: 'me' };
  const personal = await loadToday(db as never, viewer, now);
  assert.equal(personal.scope, 'personal'); assert.deepEqual(personal.decisions, []);
  assert.equal(personal.online, null); assert.equal(personal.aiWaiting, null);
  assert.ok(reads.filter(r => r.collection.endsWith('conversations')).every(r => r.filters.some(f => f[0] === 'assignedModerator' && f[2] === 'me')));
  assert.ok(reads.find(r => r.collection === 'kpi_daily')?.filters.some(f => f[0] === 'uid' && f[2] === 'me'));
  assert.ok(!reads.some(r => r.collection.includes('messages')));
  reads.length = 0;
  await loadToday(db as never, { uid: 'owner', role: 'admin', name: 'owner' }, now);
  assert.ok(reads.filter(r => r.collection.endsWith('conversations') && !r.count).every(r => r.order[0][0] === 'lastMessageAt'));
  assert.ok(reads.filter(r => !r.count && r.limit).every(r => r.limit! <= 20001), 'Every document read has an explicit ceiling');
  assert.equal(reads.find(r => r.collection === 'tasks' && !r.count)?.limit, 500, 'Money reads use bounded pages');
  assert.equal(reads.find(r => r.collection === 'payroll_statements')?.limit, 301, 'Ranking has room for historical accounts');
  assert.deepEqual(phoneVariants('+20 100 123 4567'), ['01001234567', '201001234567', '+201001234567', '00201001234567']);
  assert.deepEqual(phoneVariants('01001234567'), phoneVariants('00201001234567'));
  assert.deepEqual(phoneVariants(''), []);
  // A failed daily loader leaves independent sources usable and returns HTTP 200.
  failCollection = 'kpi_daily';
  const logged: unknown[][] = [];
  console.error = (...args: unknown[]) => { logged.push(args); };
  try {
    const partialHandler = createTodayHandler({ authorize: async () => viewer, load: v => loadToday(db as never, v, now) });
    const partialResponse = await partialHandler(req);
    assert.equal(partialResponse.status, 200);
    const partial = await partialResponse.json();
    assert.deepEqual(partial.sources.daily, { available: false, reason: 'source_failed' });
    assert.equal(partial.sources.waiting.available, true);
    assert.equal(partial.sources.money.available, true);
    assert.equal(partial.collectedToday, 0);
    assert.equal(logged.length, 1);
    await partialHandler(req);
    assert.equal(logged.length, 1, 'cached requests must not log the failure again');

    failCollection = 'leave_requests';
    const teamViewer: Operator = { uid: 'owner', role: 'admin', name: 'owner' };
    const decisionPayload = await loadToday(db as never, teamViewer, now);
    assert.equal(decisionPayload.decisions.find(d => d.href === '/dashboard/attendance/requests')?.availability?.available, false);
    assert.equal(decisionPayload.decisions.find(d => d.href === '/dashboard/pr?pending=1')?.availability?.available, true);
    assert.equal(decisionPayload.sources.people.available, true);

    failCollection = 'whatsapp_conversations';
    const conversationPayload = await loadToday(db as never, teamViewer, now);
    assert.equal(conversationPayload.sources.waiting.available, false);
    assert.equal(conversationPayload.sources.oldest.available, false);
    assert.equal(conversationPayload.sources.aiWaiting?.available, false);
    assert.equal(conversationPayload.sources.daily.available, true);
    assert.equal(conversationPayload.sources.money.available, true);

    failCollection = undefined;
    failAll = true;
    let allCalls = 0;
    clock = now;
    const allFailed = createTodayHandler({ authorize: async () => teamViewer, now: () => clock,
      load: v => { allCalls++; return loadToday(db as never, v, clock); } });
    assert.equal((await allFailed(req)).status, 200);
    await allFailed(req);
    assert.equal(allCalls, 1);
    clock += 10000;
    failAll = false;
    const recovered = await (await allFailed(req)).json();
    assert.equal(allCalls, 2, 'all-failed response expires within ten seconds');
    assert.equal(recovered.sources.daily.available, true);
  } finally { console.error = savedError; }
  console.log('✓ Today aggregation, money parity, token scope, cache TTL, failure eviction, isolated source failures and bounded DI sources');
}
main().catch(e => { console.error(e); process.exitCode = 1; });
