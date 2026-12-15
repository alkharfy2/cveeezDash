import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { dailyFixture, env, runtime } from './sanad-daily-fixtures';
import { dailySimFixtures } from '../sanad/daily/sim-fixtures';
import { runDailySimAction, type DailySimAction } from '../sanad/daily/sim';
import { reserveAllocation } from '../sanad/alloc/ledger';
import { runAllocation } from '../sanad/alloc/run';
import type { Allocation } from '../sanad/alloc/types';
import { buildSupplyReport } from '../sanad/jobs/report';
import { loadRecentMatchJobs } from '../sanad/match/pool';
import { buildFreePreview } from '../sanad/funnel/preview';
import { toMatchProfile } from '../sanad/funnel/profile';
import { metricsView } from '../sanad/metrics/view';
import { sanadLog } from '../sanad/redact';
import { OAUTH } from '../sanad/gmail/oauth';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { sanadLog.info('sim-fixtures-test', 'Skipped: FIRESTORE_EMULATOR_HOST not set'); return; }
  const projectId = `demo-simfx-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId);
  try {
    const db = getFirestore(app), f = await dailyFixture(db), nowMs = f.start;
    const sim = await f.customer(), live = await f.customer(), gatewayTest = await f.customer();
    for (const c of [sim, live, gatewayTest]) await db.doc(OAUTH.tokens + '/' + c.convId).set({ status: 'connected', subjectId: c.subjectId });
    await sim.ref.update({ transport: 'sim', gateway: null, sim: { staffUid: 'simfx-admin', label: 'fixtures' } });
    await sim.ref.update({ 'state.profile.roleIds': ['eng_civil', 'eng_mechanical', 'eng_electrical'] });
    await db.doc(`sanad_subscriptions/${sim.convId}`).update({ test: true });
    await db.doc(`sanad_subscriptions/${gatewayTest.convId}`).update({ test: true });
    const deps = { ...f.deps, runtime, env };
    const action = (kind: DailySimAction, uid = 'simfx-admin', atMs = nowMs) => runDailySimAction(deps,
      { convId: sim.convId, uid, action: kind, nowMs: atMs });

    // Case: load_fixtures twice upserts six fixed public documents and refuses another admin's conversation.
    assert.equal((await action('load_fixtures', 'another-admin')).status, 'refused');
    assert.equal((await db.collection('sanad_vacancies').get()).size, 0);
    assert.match((await action('seed_jobs')).message, /حمّل وظائف تجريبية/);
    for (const atMs of [nowMs - 60_000, nowMs]) {
      const loaded = await action('load_fixtures', 'simfx-admin', atMs);
      assert('loaded' in loaded); assert.equal(loaded.loaded, 6);
      for (const col of ['sanad_vacancies', 'sanad_postings', 'sanad_employers']) {
        const rows = await db.collection(col).get(); assert.equal(rows.size, 6);
        assert(rows.docs.every(d => d.id.startsWith('simfx_') && d.data().synthetic === true && d.data().dataClass === 'public'));
      }
    }

    // Case: seed_jobs reserves test allocations; neither live nor gateway test subscriptions can reserve fixtures.
    const seeded = await action('seed_jobs'); assert('reserved' in seeded); assert.equal(seeded.reserved, 3);
    const simRows = (await db.collection('sanad_allocations').where('convId', '==', sim.convId).get()).docs.map(d => d.data() as Allocation);
    assert.equal(simRows.length, 3); assert(simRows.every(a => a.scope === 'test' && a.state === 'reserved' && a.vacancyId.startsWith('simfx_')));
    assert.deepEqual(new Set(simRows.map(a => a.channel)), new Set(['email', 'kit']));
    const civil = dailySimFixtures(nowMs).find(v => v.vacancy.roleId === 'eng_civil')!;
    const reserve = (convId: string, vacancyId = civil.id, sourcePostingId = civil.postingId) => reserveAllocation(db,
      { convId, vacancyId, sourcePostingId, channel: 'email', score: 90, tieBreak: convId, policyVersion: 'simfx-test', runId: null, nowMs });
    for (const c of [live, gatewayTest]) assert.deepEqual(await reserve(c.convId), { status: 'refused', reason: 'synthetic_excluded' });

    // Case: real previews exclude fixtures; only stored synthetic simulator conversations may preview them.
    const profile = toMatchProfile((await sim.ref.get()).data()!.state, sim.convId)!;
    assert.equal((await buildFreePreview({ db, nowMs, pool: 'free' }, profile)).items.length, 0);
    for (const c of [live, gatewayTest]) assert.equal((await buildFreePreview({ db, nowMs, pool: 'free', convId: c.convId }, profile)).items.length, 0);
    const preview = await buildFreePreview({ db, nowMs, pool: 'free', convId: sim.convId }, profile);
    assert.equal(preview.items[0]?.vacancyId, civil.id);
    await sim.ref.update({ 'state.synthetic': false });
    assert.equal((await buildFreePreview({ db, nowMs, pool: 'free', convId: sim.convId }, profile)).items.length, 0);
    await sim.ref.update({ 'state.synthetic': true });
    assert.equal((await loadRecentMatchJobs(db, nowMs)).jobs.length, 0);
    assert.equal((await buildSupplyReport(db, nowMs)).totalVacancies, 0);

    // Case: a synthetic posting on an unmarked vacancy is refused as well.
    const realId = 'real-civil', realPostId = 'real-civil-post', realEmployerId = 'real-employer';
    await db.doc(`sanad_employers/${realEmployerId}`).set({ provisional: false });
    await db.doc(`sanad_vacancies/${realId}`).set({ ...civil.vacancy, synthetic: false, employerId: realEmployerId,
      members: { [realPostId]: civil.vacancy.members[civil.postingId] } });
    await db.doc(`sanad_postings/${realPostId}`).set({ ...civil.posting, vacancyId: realId, employerId: realEmployerId });
    assert.deepEqual(await reserve(live.convId, realId, realPostId), { status: 'refused', reason: 'synthetic_excluded' });
    const blocked = await runAllocation(db, { nowMs, by: 'simfx-admin', mode: 'plan', trigger: 'admin', budgetMs: 45_000 });
    assert.equal(blocked.assignments?.length, 0);
    await db.doc(`sanad_postings/${realPostId}`).update({ synthetic: false });

    // Case: the real daily allocator selects real supply only; live supply reports and metrics exclude simulator fixtures.
    const run = await runAllocation(db, { nowMs, by: 'simfx-admin', mode: 'run', trigger: 'cron', budgetMs: 45_000 });
    assert.equal(run.status, 'complete');
    const liveRows = (await db.collection('sanad_allocations').where('convId', '==', live.convId).get()).docs.map(d => d.data() as Allocation);
    assert.equal(liveRows.length, 1); assert.equal(liveRows[0].scope, 'live'); assert.equal(liveRows[0].vacancyId, realId);
    assert(!run.assignments?.some(a => a.vacancyId.startsWith('simfx_')));
    const report = await buildSupplyReport(db, nowMs); assert.equal(report.totalVacancies, 1); assert.equal(report.byRole.eng_civil.vacancies, 1);
    const metrics = await metricsView(db, nowMs), day = metrics.o1.days.find(d => d.ymd === f.ymd)!;
    assert.equal(metrics.subscribers.active, 1); assert.equal(day.email, 1); assert.equal(day.kit, 0);
    assert.equal((await db.collection('sanad_outbox').get()).size, 0);
    assert.equal((await db.collection('sanad_mail_attempts').get()).size, 0);
    sanadLog.info('sim-fixtures-test', 'Passed: idempotent fixture load, test-only reservations, preview, real allocator, supply and metrics isolation');
  } finally { await deleteApp(app); }
}
main().catch(error => {
  sanadLog.error('sim-fixtures-test', 'Suite failed', { frames: error instanceof Error ? error.stack?.split('\n').filter(line => /^\s+at /.test(line)) : [] });
  process.exitCode = 1;
});
