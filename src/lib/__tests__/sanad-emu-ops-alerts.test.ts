import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { cairoAt } from '../sanad/alloc/config';
import { collectSeed } from '../sanad/jobs/collect';
import { reserveBudget, settleBudget } from '../sanad/budget/ledger';
import { recordSourceRun } from '../sanad/ops/source-alerts';
import { checkSanadSessions, observeSanadSession } from '../sanad/gateway/session-health';
import { opsAlertId, type OpsAlert, type OpsAlertDeps } from '../sanad/ops/alert';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped ops alerts emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  const app = initializeApp({ projectId: `demo-ops-${randomUUID().slice(0, 8)}` }, `ops-${randomUUID()}`);
  try {
    const db = getFirestore(app), pushes: OpsAlert[] = [], bells: OpsAlert[] = [], wa: string[] = [];
    const deps: OpsAlertDeps = { db, runtime: { enabled: true, killed: false, dryRun: false },
      adminIds: async () => ['synthetic-admin'], bell: async (_id, alert) => { bells.push(alert); },
      push: async alert => { pushes.push(alert); }, alertOwner: async text => { wa.push(text); return { ok: true }; } };
    const { db: _, ...alertDeps } = deps;
    const nowMs = cairoAt('2026-12-08', '10:00'), yesterday = cairoAt('2026-12-07', '10:00');
    const source = (name: string, atMs: number, ok: boolean, yielded: number) => recordSourceRun(deps, { source: name, nowMs: atMs, ok, yielded });
    await source('telegram:synthetic', yesterday, true, 2);
    await Promise.all([source('telegram:synthetic', nowMs, false, 0), source('telegram:synthetic', nowMs, false, 0)]);
    await source('telegram:synthetic', nowMs, true, 0);
    assert.equal(pushes.length, 1); assert.equal(bells.length, 1); assert.equal(wa.length, 1);
    await source('zero', yesterday, true, 3); await source('zero', nowMs, true, 0);
    assert.equal(pushes.length, 2); assert.match(pushes[1].bodyAr, /7 أيام/);
    await source('always-empty', yesterday, true, 0); await source('always-empty', nowMs, true, 0);
    await source('old-only', cairoAt('2026-11-30', '10:00'), true, 1); await source('old-only', nowMs, true, 0);
    await source('yielded-today', nowMs, true, 1); await source('yielded-today', nowMs, true, 0);
    assert.equal(pushes.length, 2, 'never-productive, older-than-seven-days and already-productive-today sources stay quiet');
    await source('boundary', cairoAt('2026-12-01', '10:00'), true, 1); await source('boundary', nowMs, true, 0);
    assert.equal(pushes.length, 3, 'seven-day boundary is inclusive');
    // Real approved JSearch collection failure, not just the observer function.
    const collected = await collectSeed({ db, nowMs, apiKey: 'synthetic', checkProviderQuota: false,
      seed: [{ roleId: 'eng_civil', cityId: 'greater_cairo' }], holidays: new Set(), alertDeps,
      fetchImpl: async () => new Response(JSON.stringify({ error: 'private CV text customer@example.test +201001234567' }), { status: 500 }) });
    assert.equal(collected.failed, 1); assert.equal(pushes.length, 4);
    assert.equal(pushes.at(-1)?.key, 'source_jsearch_2026-12-08');
    // One search of three fails: the source works. Two of three: it does not.
    const some = async (source: string, broken: number, day: string) => { let n = 0; return collectSeed({ db, nowMs: cairoAt(day, '10:00'), apiKey: 'synthetic', source, checkProviderQuota: false, holidays: new Set(), alertDeps,
      seed: (['eng_civil', 'eng_mechanical', 'eng_electrical'] as const).map(roleId => ({ roleId, cityId: 'greater_cairo' as const })),
      fetchImpl: async () => new Response(JSON.stringify({ status: 'OK', data: { jobs: [] } }), { status: n++ < broken ? 400 : 200 }) }); };
    const one = await some('mostly_fine', 1, '2026-12-09'); assert.deepEqual([one.fetched, one.failed], [2, 1], JSON.stringify(one)); assert.equal(pushes.length, 4, 'one of three is not a stopped source');
    const two = await some('mostly_broken', 2, '2026-12-10'); assert.deepEqual([two.fetched, two.failed], [1, 2], JSON.stringify(two)); assert.equal(pushes.length, 5);
    assert(!JSON.stringify(pushes).includes('private CV text')); assert(!JSON.stringify(pushes).includes('customer@example.test'));
    console.log('✓ approved source failure + rolling seven-day zero yield, bounded state, concurrent daily dedupe');

    pushes.length = 0; bells.length = 0; wa.length = 0;
    const caps = { total: 100, freePool: 0, anchorDay: 1 };
    const request = { api: 'serpapi' as const, pool: 'paid' as const, nowMs, caps, alertDeps };
    const a = await reserveBudget(db, { ...request, amount: 71, attemptId: 'seventy' });
    assert(a.ok); assert.equal(pushes.length, 1); assert.match(pushes[0].bodyAr, /70٪/);
    const b = await reserveBudget(db, { ...request, amount: 20, attemptId: 'ninety' });
    assert(b.ok); assert.equal(pushes.length, 2); assert.match(pushes[1].bodyAr, /90٪/);
    assert((await db.doc(`sanad_alerts/budget_serpapi_${a.period}_50`).get()).exists);
    assert((await db.doc(`sanad_alerts/budget_serpapi_${a.period}_80`).get()).exists);
    assert.equal(await settleBudget(db, { api: 'serpapi', period: a.period!, attemptId: 'seventy', actual: 71, alertDeps }), true);
    const denied = await Promise.all(Array.from({ length: 4 }, (_, i) => reserveBudget(db, { ...request, amount: 10, attemptId: `denied-${i}` })));
    assert(denied.every(r => !r.ok && r.reason === 'total_cap'));
    assert.equal(pushes.length, 3); assert.match(pushes[2].bodyAr, /total_cap/);
    assert.equal(bells.length, 3); assert.equal(wa.length, 3);
    await reserveBudget(db, { ...request, nowMs: cairoAt('2027-01-02', '10:00'), amount: 101, attemptId: 'next-period' });
    assert.equal(pushes.length, 4, 'new period permits another cap-denial alert');
    // Settlement can exceed the reserve; its crossings must alert too.
    await reserveBudget(db, { ...request, api: 'apify', amount: 1, attemptId: 'settle-overrun' });
    await settleBudget(db, { api: 'apify', period: a.period!, attemptId: 'settle-overrun', actual: 95, alertDeps });
    assert.equal(pushes.length, 6);
    const providerRequest = { ...request, api: 'llm' as const, provider: 'anthropic',
      caps: { total: 1000, freePool: 50, anchorDay: 1, providerCaps: { anthropic: 100 } } };
    await reserveBudget(db, { ...providerRequest, pool: 'free', amount: 36, attemptId: 'free70' });
    await reserveBudget(db, { ...providerRequest, pool: 'free', amount: 10, attemptId: 'free90' });
    await reserveBudget(db, { ...providerRequest, pool: 'free', amount: 5, attemptId: 'free-denied' });
    await reserveBudget(db, { ...providerRequest, amount: 25, attemptId: 'provider70' });
    await reserveBudget(db, { ...providerRequest, amount: 20, attemptId: 'provider90' });
    await reserveBudget(db, { ...providerRequest, amount: 10, attemptId: 'provider-denied' });
    assert.equal(pushes.length, 12, 'free-pool and provider caps get thresholds and distinct refusal reasons');
    console.log('✓ ledger cap-denial once/API/period/reason, 70/90 reserve + settlement crossings, 50/80 preserved');

    pushes.length = 0; bells.length = 0; wa.length = 0;
    const session = 'synthetic-session';
    await db.doc(`sanad_gateway_sessions/${session}`).set({ mode: 'live' });
    await observeSanadSession({ ...deps, runtime: { enabled: true, killed: false, dryRun: true } }, session, 'FAILED', nowMs);
    assert.equal((await db.doc(`sanad_gateway_sessions/${session}`).get()).data()?.opsHealth, undefined);
    await db.doc(`sanad_gateway_sessions/${session}`).update({ mode: 'off' });
    await observeSanadSession(deps, session, 'FAILED', nowMs);
    assert.equal((await db.doc(`sanad_gateway_sessions/${session}`).get()).data()?.opsHealth, undefined);
    await db.doc(`sanad_gateway_sessions/${session}`).update({ mode: 'live' });
    await observeSanadSession(deps, session, 'WORKING', nowMs);
    await observeSanadSession(deps, session, 'STARTING', nowMs);
    await observeSanadSession(deps, session, 'FAILED', nowMs + 10 * 60_000);
    assert.equal(pushes.length, 0, 'must be down for MORE than ten minutes');
    await Promise.all([observeSanadSession(deps, session, 'FAILED', nowMs + 10 * 60_000 + 1),
      observeSanadSession(deps, session, 'FAILED', nowMs + 10 * 60_000 + 1)]);
    assert.equal(pushes.length, 1); assert.equal(bells.length, 1); assert.equal(wa.length, 0);
    await observeSanadSession(deps, session, 'STOPPED', nowMs + 11 * 60_000); assert.equal(pushes.length, 1);
    await observeSanadSession(deps, session, 'WORKING', nowMs + 12 * 60_000);
    await observeSanadSession(deps, session, 'WORKING', nowMs + 13 * 60_000);
    assert.equal(pushes.length, 2); assert.match(pushes[1].titleAr, /عادت/);
    const probe = async () => { throw new Error('VPS unreachable'); };
    await checkSanadSessions(deps, { nowMs: nowMs + 14 * 60_000, sessions: new Set([session]), probe });
    await checkSanadSessions(deps, { nowMs: nowMs + 25 * 60_000, sessions: new Set([session]), probe });
    assert.equal(pushes.length, 3, 'WAHA outage detected without a webhook');
    await checkSanadSessions(deps, { nowMs: nowMs + 26 * 60_000, sessions: new Set([session]),
      probe: async () => [{ name: session, status: 'WORKING' }] });
    assert.equal(pushes.length, 4); assert.equal(wa.length, 0);
    assert.equal(new Set(pushes.map(p => p.key)).size, 4, 'each outage and recovery has its own durable key');
    for (const a of pushes) assert((await db.doc(`sanad_ops_alerts/${opsAlertId(a.key)}`).get()).exists);
    console.log('✓ gateway: ten-minute grace, status flapping, concurrent webhook/poll dedupe, one recovery, full VPS outage');
  } finally { await deleteApp(app); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
