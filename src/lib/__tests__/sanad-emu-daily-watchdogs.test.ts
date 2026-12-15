import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { dailyFixture, env } from './sanad-daily-fixtures';
import { cairoAt } from '../sanad/alloc/config';
import { DEFAULT_DAILY_CONFIG } from '../sanad/daily/config';
import { runDailyWatchdogs } from '../sanad/daily/watchdogs';
import { digestIdFor } from '../sanad/daily/store';
import { type OpsAlert, type OpsAlertDeps } from '../sanad/ops/alert';
import { customerKillRef } from '../sanad/safety/kill';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped daily watchdog emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  const app = initializeApp({ projectId: `demo-watch-${randomUUID().slice(0, 8)}` }, `watch-${randomUUID()}`);
  try {
    const db = getFirestore(app), f = await dailyFixture(db), alerts: OpsAlert[] = [], bells: string[] = [], wa: string[] = [];
    const deps: OpsAlertDeps = { db, env: { ...env, SANAD_LIVE_DELIVERY: 'true' },
      runtime: { enabled: true, killed: false, dryRun: false }, adminIds: async () => ['synthetic-admin'],
      bell: async (_uid, alert) => { bells.push(alert.key); }, push: async alert => { alerts.push(alert); },
      alertOwner: async text => { wa.push(text); return { ok: true }; } };
    const missing = await f.customer(), missing2 = await f.customer(), test = await f.customer(), sim = await f.customer(),
      stopped = await f.customer(), unapproved = await f.customer(), killed = await f.customer(), expired = await f.customer(), hasAllocation = await f.offer();
    await db.doc(`sanad_subscriptions/${test.convId}`).update({ test: true });
    await sim.ref.update({ transport: 'sim' });
    await stopped.ref.update({ 'state.stoppedAtMs': f.start });
    await unapproved.ref.update({ 'state.master.status': 'awaiting_approval' });
    await customerKillRef(db, killed.convId).set({ killed: true });
    await db.doc(`sanad_subscriptions/${expired.convId}`).update({ endsAtMs: f.start - 1 });
    // Even a released allocation is not ZERO allocations.
    await db.doc(`sanad_allocations/${hasAllocation.a.allocId}`).update({ state: 'released' });
    await db.doc(`sanad_alloc_runs/${f.ymd}`).set({ state: 'complete', summary: { refusedByCustomer: {
      [missing.convId]: { no_matching_jobs: 3 }, [missing2.convId]: { vacancy_cap: 2 } } } });
    const at = cairoAt(f.ymd, DEFAULT_DAILY_CONFIG.digestAtLocal) + 60 * 60_000;
    const run = (nowMs: number, overrides: Partial<OpsAlertDeps> = {}, holidays?: ReadonlySet<string>) =>
      runDailyWatchdogs({ ...deps, ...overrides }, { nowMs, holidays, budgetMs: 30_000 });
    await run(at - 1);
    assert.equal((await db.doc(`sanad_digest_runs/watchdog_zero_allocations_${f.ymd}`).get()).exists, false);
    await run(at, { runtime: { enabled: true, killed: false, dryRun: true } });
    await run(at, { runtime: { enabled: false, killed: true, dryRun: false } });
    await run(at, { env: { ...env, SANAD_LIVE_DELIVERY: 'false' } });
    await run(at, {}, new Set([f.ymd]));
    await db.doc('sanad_config/alloc').update({ enabled: false }); await run(at);
    await db.doc('sanad_config/alloc').update({ enabled: true });
    assert.equal(alerts.length, 0);
    assert.equal((await db.doc(`sanad_digest_runs/watchdog_zero_allocations_${f.ymd}`).get()).exists, false,
      'deliberate controls do not consume the daily pass');
    await Promise.all([run(at), run(at)]);
    assert.equal(alerts.length, 1); assert.equal(bells.length, 1); assert.equal(wa.length, 1);
    assert.match(alerts[0].bodyAr, /عدد المشتركين: 2/);
    assert.match(alerts[0].bodyAr, /no_matching_jobs: 3/); assert.match(alerts[0].bodyAr, /vacancy_cap: 2/);
    assert(!JSON.stringify(alerts).includes('+201001234567'));
    assert(!JSON.stringify(alerts).includes('عميل تجريبي'), 'profile/CV text never enters operational alert bodies');
    assert.equal((await db.collection('sanad_outbox').get()).size, 0, 'no customer message for zero allocations');
    await run(at + 5 * 60_000); assert.equal(alerts.length, 1);
    assert.equal((await db.doc(`sanad_digest_runs/watchdog_zero_allocations_${f.ymd}`).get()).data()?.complete, true);
    let laterSubscriptionQueries = 0;
    const noScanDb = new Proxy(db, { get(target, property) {
      if (property === 'collection') return (name: string) => {
        if (name === 'sanad_subscriptions') laterSubscriptionQueries++;
        return target.collection(name);
      };
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    await run(at + 10 * 60_000, { db: noScanDb });
    assert.equal(laterSubscriptionQueries, 0, 'a completed pass must not query subscribers on subsequent ticks');

    // Two delivered digests: one missing summary and one built-but-undelivered summary.
    const undelivered = await f.customer(), healthy = await f.customer(), noDigest = await f.customer();
    // Review round 2, S3#16: a summary skipped because the day left nothing to say is not a missing summary.
    const quiet = await f.customer();
    const evening = cairoAt(f.ymd, DEFAULT_DAILY_CONFIG.summaryAtLocal) + 30 * 60_000;
    for (const c of [missing, undelivered, healthy, test, sim, killed, quiet]) {
      await db.doc(`sanad_digests/${digestIdFor(c.convId, f.ymd)}`).set({ convId: c.convId, subjectId: c.subjectId,
        ymd: f.ymd, status: 'built', deliveredAtMs: f.start, items: [] });
    }
    await undelivered.summaryRef.set({ status: 'built', subjectId: undelivered.subjectId });
    await healthy.summaryRef.set({ status: 'built', subjectId: healthy.subjectId, deliveredAtMs: evening - 1 });
    await noDigest.summaryRef.set({ status: 'built', subjectId: noDigest.subjectId });
    await quiet.summaryRef.set({ status: 'skipped', reason: 'nothing_to_say', subjectId: quiet.subjectId });
    await run(evening - 1); assert.equal(alerts.length, 1);
    await Promise.all([run(evening), run(evening)]);
    assert.equal(alerts.length, 2); assert.equal(bells.length, 2); assert.equal(wa.length, 2);
    assert.match(alerts[1].bodyAr, /ملخص مكتمل: 2/);
    await run(evening + 60_000); assert.equal(alerts.length, 2);
    assert.equal((await db.collection('sanad_outbox').get()).size, 0);
    console.log('✓ daily watchdogs: grace, aggregate once under concurrency, test/sim/control exclusions, refusal reasons, summary build/delivery, no customer message');
  } finally { await deleteApp(app); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
