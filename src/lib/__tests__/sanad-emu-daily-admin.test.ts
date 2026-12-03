import './sanad-test-guard';
import assert from 'node:assert/strict';
import { sanadLog } from '../sanad/redact';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { NextRequest } from 'next/server';
import { POST as simPOST } from '../../app/api/sanad/sim/action/route';
import { simIdentity } from '../sanad/funnel/sim-api';
import { runDigests } from '../sanad/daily/digest';
import { GET, POST } from '../../app/api/sanad/daily/route';
import { dailyFixture, env, runtime } from './sanad-daily-fixtures';
import { cairoAt } from '../sanad/alloc/config';
import { readDailyConfig, readDailyConfigWithStatus, DEFAULT_DAILY_CONFIG } from '../sanad/daily/config';
import { dailyAdminView } from '../sanad/daily/admin';
import { runDailySimAction } from '../sanad/daily/sim';
import { replyToDigest } from '../sanad/daily/store';
import { readTranscript } from '../sanad/funnel/store';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { sanadLog.info('daily-admin-test', 'Skipped: FIRESTORE_EMULATOR_HOST not set'); return; }
  const app = initializeApp({ projectId: `demo-daily-admin-${randomUUID().slice(0, 8)}` });
  const db = getFirestore(app), auth = getAuth(app), originalVerify = auth.verifyIdToken;
  // Local auth fake only; the real requireOperator still reads the operator role from the emulator.
  auth.verifyIdToken = async token => ({ uid: token, sub: token } as DecodedIdToken);
  process.env.SANAD_ENABLED = 'true';
  const ymd = '2026-11-23', atMs = cairoAt(ymd, '10:00');
  const request = (method = 'GET', body?: unknown, uid = 'daily-admin', query = `ymd=${ymd}`) => new NextRequest(`http://localhost/api/sanad/daily?${query}`, {
    method, headers: { authorization: `Bearer ${uid}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    await db.doc('users/daily-admin').set({ role: 'admin', isActive: true });
    await db.doc('users/daily-staff').set({ role: 'moderator', isActive: true });
    for (const handler of [GET, POST]) assert.equal((await handler(request(handler === GET ? 'GET' : 'POST', undefined, 'daily-staff'))).status, 403);
    assert.equal((await GET(request('GET', undefined, 'daily-admin', 'ymd=2026-02-30'))).status, 400);
    // Missing configuration is a normal, valid disabled default.
    assert.deepEqual(await readDailyConfigWithStatus(db), { valid: true, config: DEFAULT_DAILY_CONFIG });
    // The route itself refuses a gateway document even under a staff simulator identity.
    Object.assign(process.env, { SANAD_ID_PEPPER: env.SANAD_ID_PEPPER, SANAD_R2_BUCKET: 'synthetic-private',
      SANAD_R2_ACCESS_KEY_ID: 'synthetic-access', SANAD_R2_SECRET_ACCESS_KEY: 'synthetic-secret',
      SANAD_R2_S3_ENDPOINT: 'http://127.0.0.1:1' });
    const gatewayIdentity = simIdentity('daily-admin', 'بوابة');
    await db.doc(`sanad_conversations/${gatewayIdentity.convId}`).set({ transport: 'gateway', sim: { staffUid: 'daily-admin' } });
    assert.equal((await simPOST(request('POST', { label: 'بوابة', action: 'digest_now' }))).status, 404);
    assert.equal((await simPOST(request('POST', { label: 'بوابة', action: 'digest_now' }, 'daily-staff'))).status, 403);
    const f = await dailyFixture(db, ymd, { realDigests: true });
    const c = await f.customer();
    await c.ref.update({ 'sim.label': 'تجربة', 'state.autopilot.status': 'on' });
    const poison = { applyInbox: 'private@example.test', token: 'secret-bearer', text: 'PRIVATE MESSAGE', cv: 'PRIVATE CV' };
    await db.doc('sanad_digests/one').set({ ymd, status: 'built', deliveredAtMs: atMs, ...poison });
    await db.doc('sanad_digests/two').set({ ymd, status: 'skipped', reason: 'stopped', ...poison });
    await db.doc('sanad_digests/old').set({ ymd: '2026-11-22', status: 'built', deliveredAtMs: cairoAt('2026-11-22', '10:00') });
    await db.doc('sanad_summaries/one').set({ ymd, status: 'built', deliveredAtMs: atMs, ...poison });
    await db.doc('sanad_summaries/two').set({ ymd, status: 'skipped', reason: 'nothing_to_say' });
    for (const [id, values] of Object.entries({ waiting: { state: 'reserved', channel: 'email', approvedAtMs: atMs },
      sent: { state: 'consumed', channel: 'email', consumedAtMs: atMs }, kit: { state: 'delivered', channel: 'kit', deliveredAtMs: atMs },
      review: { state: 'reserved', needsReview: true, reviewReason: 'content_changed_after_approval' },
      ambiguous: { state: 'authorised', needsReview: true, reviewReason: 'secret-bearer' } })) {
      await db.doc(`sanad_allocations/${id}`).set({ convId: c.convId, ...poison, ...values });
    }
    await db.doc('sanad_dry_sends/one').set({ atMs, ...poison });
    await db.doc('sanad_dry_sends/old').set({ atMs: cairoAt('2026-11-22', '23:55') });
    await db.doc('sanad_suppressed_inboxes/secret-inbox').set({ atMs, releasedAtMs: null, ...poison });
    await db.doc('sanad_alerts/one').set({ kind: 'daily_noack', ymd, convId: c.convId, ...poison });
    await db.doc('sanad_alerts/other').set({ kind: 'other', ymd, convId: c.convId });
    await db.doc('sanad_alerts/stalled').set({ kind: 'daily_stalled', ymd, convId: c.convId, sent: true, ...poison });
    await db.doc('sanad_alerts/alloc_pending').set({ kind: 'daily_alloc_pending', ymd, sent: false, ...poison });
    await db.doc('sanad_alerts/stalled_old').set({ kind: 'daily_stalled', ymd: '2026-11-22', convId: c.convId });
    const response = await GET(request()); assert.equal(response.status, 200);
    const view = await response.json();
    assert.equal(view.configValid, true);
    assert.deepEqual(view.digests, { built: 1, skipped: 1, delivered: 1, skippedByReason: { stopped: 1 } });
    assert.deepEqual(view.summaries, { built: 1, skipped: 1, delivered: 1, skippedByReason: { nothing_to_say: 1 } });
    assert.equal(view.queue.approvedWaiting, 1); assert.equal(view.queue.sentToday, 1); assert.equal(view.queue.dryToday, 1);
    assert.equal(view.queue.needsReview, 2); assert.equal(view.queue.ambiguous, 1);
    assert.equal(view.kitsDelivered, 1); assert.deepEqual(view.bounce, { suppressedAdded: 1, releasesPending: 1 });
    assert.equal(view.autopilotCustomers, 1); assert.equal(view.alerts.count, 1);
    assert.equal(view.alerts.stalledCount, 2, 'both claimed alert kinds count only for the selected day');
    assert.doesNotMatch(JSON.stringify(view), /applyInbox|@|token|secret-bearer|PRIVATE MESSAGE|PRIVATE CV|secret-inbox/);
    const before = await readDailyConfig(db);
    assert.equal((await POST(request('POST', { switch: 'sendEnabled', value: false }))).status, 200);
    const after = await readDailyConfig(db);
    assert.deepEqual(after, { ...before, sendEnabled: false, updatedBy: 'daily-admin', updatedAtMs: after.updatedAtMs });
    assert.equal((await db.collection('sanad_config_audit').get()).size, 1);
    for (const body of [{ switch: 'dryRun', value: false }, { switch: 'enabled', value: 'true' }, { switch: 'enabled', value: true, sendEnabled: true }]) {
      assert.equal((await POST(request('POST', body))).status, 400);
    }
    const suppressionId = 'b'.repeat(32), suppressionRef = db.doc(`sanad_suppressed_inboxes/${suppressionId}`);
    await suppressionRef.set({ inboxKey: suppressionId, scope: 'live', status: 'pending', reports: 1, atMs,
      customerKeys: ['private-customer-key'], releasedAtMs: atMs, ...poison });
    const pending = await (await GET(request())).json();
    assert.deepEqual(pending.inboxSuppressions.items, [{ id: suppressionId, scope: 'live', status: 'pending', reports: 1 }]);
    assert.doesNotMatch(JSON.stringify(pending), /private-customer-key|customerKeys|PRIVATE MESSAGE|private@example/);
    for (const action of ['confirm', 'release']) {
      assert.equal((await POST(request('POST', { suppressionId, action }, 'daily-staff'))).status, 403);
      assert.equal((await suppressionRef.get()).data()?.status, 'pending');
    }
    for (const body of [{ suppressionId, action: 'typo' }, { suppressionId: '../invalid', action: 'confirm' },
      { suppressionId, action: 'release', extra: true }, { suppressionId, action: 'confirm', by: 'spoofed' }])
      assert.equal((await POST(request('POST', body))).status, 400);
    assert.equal((await POST(request('POST', { suppressionId: 'c'.repeat(32), action: 'confirm' }))).status, 404);
    assert.equal((await POST(request('POST', { suppressionId, action: 'confirm' }))).status, 200);
    assert.equal((await suppressionRef.get()).data()?.status, 'confirmed');
    assert.equal((await suppressionRef.get()).data()?.decidedBy, 'daily-admin');
    assert.equal((await POST(request('POST', { suppressionId, action: 'release' }))).status, 200);
    assert.equal((await suppressionRef.get()).data()?.status, 'released');
    assert.deepEqual((await suppressionRef.get()).data()?.customerKeys, []);
    assert.equal((await suppressionRef.get()).data()?.reports, 1);
    console.log('✓ suppression decisions require admin, validate inputs, retain counts and project no customer content');
    // Concurrent changes must merge against the config read inside each audit transaction.
    await Promise.all([POST(request('POST', { switch: 'statusPageEnabled', value: true })), POST(request('POST', { switch: 'testScope', value: false }))]);
    const merged = await readDailyConfig(db); assert(merged.statusPageEnabled); assert.equal(merged.testScope, false);
    // Counts stay exact past the list cap, and neither list can return a 201st record.
    const batch = db.batch();
    for (let i = 0; i < 205; i++) {
      batch.set(db.doc(`sanad_allocations/bounded_${i}`), { convId: c.convId, state: 'reserved', needsReview: true, ...poison });
      batch.set(db.doc(`sanad_alerts/bounded_${i}`), { convId: c.convId, kind: 'daily_noack', ymd, ...poison });
    }
    await batch.commit();
    const bounded = await dailyAdminView(db, ymd, process.env);
    assert.equal(bounded.queue.needsReview, 207); assert.equal(bounded.queue.items.length, 200); assert(bounded.queue.truncated);
    assert.equal(bounded.alerts.count, 206); assert.equal(bounded.alerts.items.length, 200); assert(bounded.alerts.truncated);
    assert.doesNotMatch(JSON.stringify(bounded), /applyInbox|@|token|secret-bearer|PRIVATE MESSAGE/);
    // Intentional shutdown stays distinguishable from malformed stored settings.
    await db.doc('sanad_config/daily').set(DEFAULT_DAILY_CONFIG);
    const disabled = await (await GET(request())).json();
    assert.equal(disabled.configValid, true); assert.equal(disabled.config.enabled, false);
    const disabledRun = await runDigests(f.deps, { nowMs: atMs });
    assert.equal(disabledRun.status, 'daily_disabled'); assert.equal(disabledRun.diagnostic, undefined);
    // Corrupt stored configuration is visible to admins, but never enables sends or writes a repair.
    const auditCount = (await db.collection('sanad_config_audit').get()).size;
    for (const corrupt of [
      { ...DEFAULT_DAILY_CONFIG, enabled: 'true', sendEnabled: true },
      { ...DEFAULT_DAILY_CONFIG, enabled: true, sendEnabled: true, autopilotEnabled: true, statusPageEnabled: true,
        minGapMinutes: 25, maxGapMinutes: 8, updatedBy: 'PRIVATE CONFIG' },
    ]) {
      await db.doc('sanad_config/daily').set(corrupt);
      const invalidResponse = await GET(request()); assert.equal(invalidResponse.status, 200);
      const invalid = await invalidResponse.json();
      assert.equal(invalid.configValid, false);
      for (const key of ['enabled', 'sendEnabled', 'autopilotEnabled', 'statusPageEnabled']) assert.equal(invalid.config[key], false);
      assert.doesNotMatch(JSON.stringify(invalid), /PRIVATE CONFIG/);
      assert.deepEqual(await readDailyConfig(db), DEFAULT_DAILY_CONFIG);
      const diagnostic = await runDigests(f.deps, { nowMs: atMs });
      assert.equal(diagnostic.status, 'daily_disabled'); assert.equal(diagnostic.diagnostic, 'invalid_daily_config');
      assert.equal(diagnostic.built, 0); assert.equal(diagnostic.queued, 0);
      const send = await f.run(atMs, { sender: { kind: 'gmail', async send() { assert.fail('Invalid config must not send'); } } });
      assert.equal(send.status, 'send_disabled'); assert.equal(send.sent, 0); assert.equal(send.dryRun, 0);
      assert.equal(f.prepared.length, 0); assert.equal(f.sent.length, 0);
      assert.deepEqual((await db.doc('sanad_config/daily').get()).data(), corrupt);
      assert.equal((await db.collection('sanad_config_audit').get()).size, auditCount);
      assert.equal((await db.collection('sanad_dry_sends').get()).size, 2);
    }
    await db.doc('sanad_config/daily').set(merged);
    // A separate project keeps count-only seed records out of builder tests.
    const simApp = initializeApp({ projectId: `demo-daily-sim-${randomUUID().slice(0, 8)}` }, 'daily-sim');
    try {
      const simDb = getFirestore(simApp), sim = await dailyFixture(simDb, ymd, { realDigests: true });
      const mine = await sim.customer(), other = await sim.customer(), gateway = await sim.customer();
      for (const person of [mine, other]) {
        await person.ref.update({ transport: 'sim', gateway: null, sim: { staffUid: 'daily-admin', label: 'تجربة' } });
        await simDb.doc(`sanad_subscriptions/${person.convId}`).update({ test: true });
      }
      for (const person of [mine, other, gateway]) await sim.offer(person, false, person === mine ? 'kit' : 'email');
      await simDb.doc('sanad_config/daily').set({ ...DEFAULT_DAILY_CONFIG, enabled: false });
      const deps = { ...sim.deps, runtime, env };
      const run = (convId: string, action: 'digest_now' | 'summary_now' | 'seed_jobs', nowMs = cairoAt(ymd, '07:00'), uid = 'daily-admin') => runDailySimAction(deps, { convId, uid, action, nowMs });
      assert.equal((await run(gateway.convId, 'digest_now')).status, 'refused');
      assert.equal((await run(mine.convId, 'digest_now', atMs, 'another-admin')).status, 'refused');
      await assert.rejects(runDigests(deps, { nowMs: atMs, onlyConvId: gateway.convId }), /Not a simulator/);
      const untouched = (await other.ref.get()).data();
      const otherAllocations = (await simDb.collection('sanad_allocations').where('convId', '==', other.convId).get()).docs.map(d => d.data());
      const gatewayBefore = (await gateway.ref.get()).data();
      const digestRun = await run(mine.convId, 'digest_now'); assert('built' in digestRun); assert.equal(digestRun.built, 1);
      await run(mine.convId, 'digest_now');
      assert.equal((await simDb.collection('sanad_digests').get()).size, 1);
      assert((await readTranscript(simDb, mine.convId)).some(m => m.dir === 'out'));
      const approved = await replyToDigest(simDb, mine.convId, { kind: 'numbers', numbers: [1] },
        { nowMs: cairoAt(ymd, '07:05'), inboundAtMs: cairoAt(ymd, '07:05') });
      assert(approved.kind === 'result'); assert.deepEqual(approved.approved, [1]);
      const summaryRun = await run(mine.convId, 'summary_now', cairoAt(ymd, '07:10')); assert('built' in summaryRun); assert.equal(summaryRun.built, 1); await run(mine.convId, 'summary_now', cairoAt(ymd, '07:10'));
      assert.equal((await simDb.collection('sanad_summaries').get()).size, 1);
      assert((await readTranscript(simDb, mine.convId)).filter(m => m.dir === 'out').length >= 2);
      assert.equal((await readTranscript(simDb, other.convId)).length, 0);
      assert.deepEqual((await other.ref.get()).data(), untouched);
      assert.deepEqual((await gateway.ref.get()).data(), gatewayBefore);
      assert.deepEqual((await simDb.collection('sanad_allocations').where('convId', '==', other.convId).get()).docs.map(d => d.data()), otherAllocations);
      assert.equal((await simDb.collection('sanad_outbox').get()).size, 0);
      assert.equal((await simDb.collection('sanad_dry_sends').get()).size, 0);
      assert.equal((await dailyAdminView(simDb, ymd, process.env)).digests.built, 1);
      const seed = await run(mine.convId, 'seed_jobs'); assert('reserved' in seed && seed.reserved! <= 3);
      assert.equal((await simDb.collection('sanad_allocations').where('convId', '==', gateway.convId).get()).size, 1);
    } finally { await deleteApp(simApp); }
    sanadLog.info('daily-admin-test', 'Counts, privacy, authorisation, atomic switches and isolated simulator builders passed');
  } finally { auth.verifyIdToken = originalVerify; await deleteApp(app); }
}
main().catch(error => {
  sanadLog.error('daily-admin-test', 'Suite failed', { frames: error instanceof Error ? error.stack?.split('\n').filter(line => /^\s+at /.test(line)) : [] });
  process.exitCode = 1;
});
