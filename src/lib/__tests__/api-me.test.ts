import assert from 'node:assert/strict';
import { NextResponse } from 'next/server';
import { createCapabilityGuard } from '../access/guard';
import { createPerformanceHandler } from '../kpi/server/performance-api';
import { scorecard, type ScorecardInput } from '../kpi/scorecard';
import type { Daily } from '../kpi/server/processor';
import type { PerformanceSource } from '../kpi/performance';

async function main() {
  const input: ScorecardInput = { workingDays: 33, approvedLeaveDays: 0, absenceDays: 0, pmTargetPerDay: 2, collected: 0, pmCopies: 0, prAgreements: 0, prContacts: 0, crossSell: 0, firstReplyMeanSec: 50, activeMinutes: 100, customers: 1, boughtCustomers: 0 };
  function source(uid: string, name: string, activeMinutes: number): PerformanceSource {
    return { uid, name, card: scorecard({ ...input, activeMinutes }), days: [{ uid, cycleKey: '2026-10', ymd: '2026-10-01', firstReplies: { count: 1, sumSec: 50, buckets: Array.from({ length: 121 }, (_, i) => i === 10 ? 1 : 0) }, customers: ['secret-customer-' + uid], activeMinutes, lateStartMinutes: 0, replyDelayMinutes: 0, unanswered: 0, placeholders: 0, aiFirstExcluded: 0, humanMessages: 1 } as Daily] };
  }
  const sources = [source('own', 'My name', 100), source('secret-peer-uid', 'Secret peer name', 923)];
  let loads = 0;
  const authorize = createCapabilityGuard({ verifyToken: async token => ({ uid: token }), loadUser: async () => ({ role: 'moderator' }) });
  const deps = { authorize, load: async (cycle: string) => { assert.equal(cycle, '2026-10'); loads++; return sources; } };
  const me = createPerformanceHandler(deps, 'me');
  const req = (query: string, token = 'own') => new Request('http://localhost/api/kpi/me?' + query, { headers: { authorization: 'Bearer ' + token } });
  const response = await me(req('cycle=2026-10&uid=secret-peer-uid'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const data = await response.json();
  assert.equal(data.metrics.uid, 'own');
  assert.equal(data.metrics.activeMinutes, 100);
  assert.deepEqual(data.rank, { rank: 2, of: 2 });
  assert.equal(data.teamAverage.activeMinutes, 511.5);
  assert.equal(data.replyTargetSec, 80);
  assert.equal(data.weekly.length, 7);
  const json = JSON.stringify(data);
  for (const secret of ['secret-peer-uid', 'Secret peer name', 'secret-customer']) assert.equal(json.includes(secret), false);
  assert.equal('moderators' in data, false);
  assert.ok(Object.values(data.teamAverage).every(v => v === null || typeof v === 'number'));
  assert.equal((await me(req('cycle=invalid'))).status, 400);
  assert.equal(loads, 1);
  assert.equal((await me(new Request('http://localhost/api/kpi/me?cycle=2026-10'))).status, 401);
  assert.equal(loads, 1);
  assert.equal((await createPerformanceHandler(deps, 'team')(req('cycle=2026-10'))).status, 403);
  assert.equal(loads, 1);
  assert.equal((await me(req('cycle=2026-10', 'missing'))).status, 404);
  const team = createPerformanceHandler({ ...deps, authorize: createCapabilityGuard({ verifyToken: async () => ({ uid: 'owner' }), loadUser: async () => ({ role: 'admin' }) }) }, 'team');
  const teamData = await (await team(req('cycle=2026-10'))).json();
  assert.equal(teamData.moderators.length, 2);
  assert.equal(teamData.moderators[0].name, 'My name');
  let frozenReads = 0;
  const frozenMe = createPerformanceHandler({ ...deps, frozen: async () => { frozenReads++; return teamData.moderators; }, load: async () => { throw new Error('Closed cycles must not load live evidence'); } }, 'me');
  const frozenData = await (await frozenMe(req('cycle=2026-10&uid=secret-peer-uid'))).json();
  assert.deepEqual(frozenData, data, 'Frozen own view keeps score, rank, pace, metrics and weekly values');
  assert.equal(frozenReads, 1);
  for (const secret of ['secret-peer-uid', 'Secret peer name', 'secret-customer']) assert.equal(JSON.stringify(frozenData).includes(secret), false);
  const grantedEmployee = createPerformanceHandler({ ...deps, authorize: async () => ({ uid: 'own', name: 'own', role: 'moderator', access: { role: 'moderator', grants: ['kpi.viewTeam'] } }) }, 'team');
  assert.equal((await grantedEmployee(req('cycle=2026-10'))).status, 403, 'An employee cannot see peers even with a delegated team grant');
  const failed = createPerformanceHandler({ authorize, load: async () => { throw new Error('injected failure'); } }, 'me');
  const original = console.error;
  console.error = () => {};
  try { assert.equal((await failed(req('cycle=2026-10'))).status, 500); }
  finally { console.error = original; }
  console.log('✓ /me token identity, privacy projection, server averages, ranks, auth, errors and team gate (DI)');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
