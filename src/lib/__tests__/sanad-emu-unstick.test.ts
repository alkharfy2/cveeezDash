import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { dailyFixture, env, DAY, session } from './sanad-daily-fixtures';
import { runSystemHandoffReturns } from '../sanad/gateway/auto-return';
import { performGatewayAction } from '../sanad/gateway/actions';
import { flipToHuman, handoffOrigin } from '../sanad/gateway/ownership';
import { conversationIdFor } from '../sanad/funnel/ids';
import { ensureConversation } from '../sanad/funnel/store';
import { initialFunnelState } from '../sanad/funnel/engine';
import { runFunnelTurn } from '../sanad/funnel/runner';
import { saveGatewayOutboundMessage } from '../gateway/save';
import { assignConversation } from '../whatsapp/assign';
import { applicationContentHash } from '../sanad/cv/application';
import { resolveReview } from '../sanad/alloc/ledger';
import { customerDayKey } from '../sanad/alloc/keys';
import { DEFAULT_ALLOC_CONFIG } from '../sanad/alloc/config';
import { loadAllocationSnapshot } from '../sanad/alloc/snapshot';
import { runAllocation } from '../sanad/alloc/run';
import { DEFAULT_MATCH_POLICY } from '../sanad/match/policy';
import { runDigests } from '../sanad/daily/digest';
import { runDailyWatchdogs } from '../sanad/daily/watchdogs';
import { stalledCustomerRef } from '../sanad/daily/stalled-alerts';
import { MASTER_REMINDER_VERSIONS } from '../sanad/daily/master-reminder-store';
import { prepareReconnect } from '../sanad/gmail/reconnect';
import { GMAIL_FIRST_CONNECT } from '../sanad/funnel/copy';
import { OAUTH, GMAIL_SEND_SCOPE } from '../sanad/gmail/oauth';
import { refreshGmailAccess } from '../sanad/gmail/access';
import { readGmailConfig } from '../sanad/gmail/config';
import { sealSecret, tokenAad } from '../sanad/gmail/token-crypto';
import { fakeKek, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET } from './sanad-gmail-fixtures';
import type { Conversation } from '../sanad/funnel/store';
import type { OpsAlert, OpsAlertDeps } from '../sanad/ops/alert';

const HOUR = 3_600_000;
const live = { enabled: true, killed: false, dryRun: false };
const liveEnv = { ...env, NODE_ENV: 'production', SANAD_DRY_RUN: 'false', SANAD_LIVE_DELIVERY: 'true' };
async function scenario(name: string, test: (db: Firestore) => Promise<void>) {
  const projectId = `demo-unstick-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId);
  const db = getFirestore(app);
  try { await test(db); console.log(`✓ ${name}`); }
  finally { await db.terminate(); await deleteApp(app); }
}
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped unstick: FIRESTORE_EMULATOR_HOST not set'); return; }
  await scenario('system return: three hours, silent, fenced against staff and customer choices', async db => {
    const f = await dailyFixture(db), at = f.start;
    await db.doc('sanad_config/runtime').set({ dryRun: false });
    await db.doc(`sanad_gateway_sessions/${session}`).set({ mode: 'live' });
    const deps = { db, blobStore: f.blobStore, env: liveEnv };
    let serial = 0;
    async function seed(detail: string) {
      const gatewayId = `${session}__20100000${++serial}`, convId = conversationIdFor('gateway', gatewayId, liveEnv);
      await ensureConversation(db, { convId, transport: 'gateway', numberHash: `synthetic-${serial}`, nowMs: at,
        synthetic: true, gateway: { conversationId: gatewayId, session } });
      const state = { ...initialFunnelState({ nowMs: at, synthetic: true }), owner: 'human' as const, stage: 'active' as const,
        handoff: { reason: detail as 'unclassified', atMs: at, inboundId: 'synthetic', resumeStage: 'active' as const } };
      await db.doc(`sanad_conversations/${convId}`).update({ state });
      const sanad = flipToHuman({ owner: 'sanad', reason: 'returned', decidedBy: 'test', sinceMs: at - 1, seq: 1, protected: true, convId },
        { reason: 'handoff', detail, decidedBy: 'sanad', nowMs: at });
      const ref = db.doc(`gateway_conversations/${gatewayId}`);
      await ref.set({ channelNumberId: session, clientPhone: '201000000001', assignedModerator: 'synthetic-staff', sanad });
      return { ref, convId, gatewayId, sanad };
    }
    for (const detail of ['unclassified', 'edit_rounds', 'extraction_failed', 'master_pdf_gate', 'preview_failed', 'no_track'])
      assert.equal(handoffOrigin('handoff', detail), 'system');
    for (const detail of ['ad_lead', 'human_request', 'cv_request', 'both', 'no_cv', 'price_cv', 'mixed', 'subscribe', 'price', 'payment', 'paywall_media'])
      assert.equal(handoffOrigin('handoff', detail), 'customer');
    assert.equal(handoffOrigin('handoff', 'moderator'), 'staff');
    for (const reason of ['send_denied', 'worker_failed']) assert.equal(handoffOrigin(reason), 'system');
    const system = await seed('unclassified'), staff = await seed('edit_rounds'), customer = await seed('payment'), humanRequest = await seed('human_request');
    // Exercise the actual save on a protected conversation already owned by a human.
    await saveGatewayOutboundMessage({ session, brandId: 'test', conversationId: staff.gatewayId,
      customerPhone: '201000000001', text: 'staff response', providerMessageId: randomUUID(), sentBy: 'synthetic-staff' },
    { db, assignConversation, supersedeGatewaySuggestions: async () => {} });
    // The staff reply is recorded without rewriting the handoff (origin/reason/seq stay); it blocks the return.
    assert.equal((await staff.ref.get()).data()!.sanad.handoffOrigin, 'system');
    assert.equal(typeof (await staff.ref.get()).data()!.sanad.lastStaffMessageAtMs, 'number');
    await runSystemHandoffReturns(deps, { nowMs: at + 3 * HOUR - 1, budgetMs: 30_000 });
    assert.equal((await system.ref.get()).data()!.sanad.owner, 'human');
    await runSystemHandoffReturns({ ...deps, env: { ...liveEnv, SANAD_KILL: 'true' } }, { nowMs: at + 3 * HOUR });
    assert.equal((await system.ref.get()).data()!.sanad.owner, 'human');
    await runSystemHandoffReturns(deps, { nowMs: at + 3 * HOUR, budgetMs: 30_000 });
    const returned = (await system.ref.get()).data()!.sanad;
    assert.equal(returned.owner, 'sanad'); assert.equal(returned.seq, 3);
    const resumed = (await db.doc(`sanad_conversations/${system.convId}`).get()).data()!;
    assert.equal(resumed.state.owner, 'sanad'); assert.equal(resumed.state.stage, 'active'); assert.equal(resumed.state.handoff, null);
    for (const c of [staff, customer, humanRequest]) assert.equal((await c.ref.get()).data()!.sanad.owner, 'human');
    assert.equal((await db.collection('sanad_outbox').count().get()).data().count, 0);
    // An in-flight return must not commit after a staff reply advances the gateway fence.
    const raced = await seed('unclassified');
    await assert.rejects(performGatewayAction({ ...deps, runtimeFresh: async () => live, turn: async (turnDeps, req) => {
      const current = (await raced.ref.get()).data()!.sanad;
      await raced.ref.update({ sanad: flipToHuman(current, { reason: 'human_reply', decidedBy: 'staff', nowMs: at + 3 * HOUR }) });
      return runFunnelTurn(turnDeps, req);
    } }, { conversationId: raced.gatewayId, action: 'return', uid: 'sanad-auto-return', role: 'system',
      atMs: at + 3 * HOUR, automatic: true, expectedSeq: raced.sanad.seq }));
    assert.equal((await raced.ref.get()).data()!.sanad.owner, 'human');
    assert.equal((await db.doc(`sanad_conversations/${raced.convId}`).get()).data()!.state.owner, 'human');
  });
  await scenario('a CV order nobody took: back to the job search after an hour if they wrote again, still on the staff list', async db => {
    const f = await dailyFixture(db), at = f.start, line = 'gw_cveeez_9b887060', lineEnv = { ...liveEnv, SANAD_GATEWAY_SESSIONS: line };
    await db.doc('sanad_config/runtime').set({ dryRun: false });
    await db.doc(`sanad_gateway_sessions/${line}`).set({ mode: 'live' });
    const seed = async (n: number, wroteAgain: boolean, answered = false) => {
      const gatewayId = `${line}__20100000${n}`, convId = conversationIdFor('gateway', gatewayId, lineEnv);
      await ensureConversation(db, { convId, transport: 'gateway', numberHash: `synthetic-cv-${n}`, nowMs: at, synthetic: true, gateway: { conversationId: gatewayId, session: line } });
      await db.doc(`sanad_conversations/${convId}`).update({ state: { ...initialFunnelState({ nowMs: at, synthetic: true }), owner: 'human', stage: 'job_search',
        handoff: { reason: 'cv_request', atMs: at, inboundId: 'synthetic', resumeStage: 'job_search' } } });
      const sanad = { ...flipToHuman({ owner: 'sanad', reason: 'returned', decidedBy: 'test', sinceMs: at - 1, seq: 1, protected: true, convId },
        { reason: 'handoff', detail: 'cv_request', decidedBy: 'sanad', nowMs: at }), stage: 'job_search' };
      const ref = db.doc(`gateway_conversations/${gatewayId}`);
      await ref.set({ channelNumberId: line, clientPhone: `20100000000${n}`, sanad, escalated: true, escalationReason: 'sanad:cv_request',
        lastInboundAt: new Date(wroteAgain ? at + 10 * 60_000 : at - 1000), lastMessageDirection: answered ? 'outbound' : 'inbound' });
      return ref;
    };
    const waiting = await seed(1, true), quiet = await seed(2, false), served = await seed(3, true, true);
    const deps = { db, blobStore: f.blobStore, env: lineEnv };
    await runSystemHandoffReturns(deps, { nowMs: at + HOUR - 1, budgetMs: 30_000 }); assert.equal((await waiting.get()).data()!.sanad.owner, 'human');
    await runSystemHandoffReturns(deps, { nowMs: at + HOUR, budgetMs: 30_000 });
    const back = (await waiting.get()).data()!; assert.equal(back.sanad.owner, 'sanad'); assert.equal(back.escalated, true); assert.equal(back.escalationReason, 'sanad:cv_request');
    for (const ref of [quiet, served]) assert.equal((await ref.get()).data()!.sanad.owner, 'human');
  });
  await scenario('E7 refunds changed approval and legacy reserved reviews, never authorises or sends', async db => {
    const f = await dailyFixture(db), x = await f.offer();
    const day = db.doc(`sanad_alloc_customer_day/${customerDayKey('live', x.convId, f.ymd)}`);
    assert.equal((await day.get()).data()!.reservations, 1);
    const changed = { ...x.record, email: { ...x.record.email!, body: { ...x.record.email!.body, text: 'Changed bytes' } } };
    changed.contentHash = applicationContentHash(changed);
    await db.doc(`sanad_tailored/${x.a.applicationId}`).set(changed);
    assert.equal((await f.run()).released, 1);
    const a = await f.allocation(x.a.allocId);
    assert.equal(a.state, 'released'); assert.equal(a.releaseReason, 'content_changed');
    assert.equal((await day.get()).data()!.reservations, 0); assert.equal(a.authorisedAtMs, null);
    await f.run(); assert.equal(f.sent.length, 0); assert.equal((await day.get()).data()!.reservations, 0);
    const legacy = await f.offer();
    await db.doc(`sanad_allocations/${legacy.a.allocId}`).update({ needsReview: true, reviewReason: 'content_changed_after_approval' });
    assert.equal((await f.run()).released, 1); assert.equal(f.sent.length, 0);
    const staff = await f.offer();
    await db.doc(`sanad_allocations/${staff.a.allocId}`).update({ needsReview: true, reviewReason: 'content_changed_after_approval' });
    assert.deepEqual(await resolveReview(db, staff.a.allocId, { verdict: 'sent', by: 'staff', nowMs: f.start }),
      { status: 'refused', reason: 'not_authorised' });
    assert.equal((await resolveReview(db, staff.a.allocId, { verdict: 'not_sent', by: 'staff', nowMs: f.start })).status, 'updated');
    assert.equal((await f.allocation(staff.a.allocId)).releaseReason, 'content_changed');
    assert.equal((await db.doc(`sanad_alloc_customer_day/${customerDayKey('live', staff.convId, f.ymd)}`).get()).data()!.reservations, 0);
  });
  await scenario('sealed digest exclusions refund immediately and keep published numbering immutable', async db => {
    const f = await dailyFixture(db, '2026-11-23', { realDigests: true }), c = await f.customer();
    const included = await f.offer(c, false, 'kit'), excluded = [];
    for (const [status, reason] of [['blocked', 'brief_unparsed'], ['needs_answer', 'missing_answer'], ['blocked', 'posting_changed'], ['blocked', 'model_unavailable']]) {
      const x = await f.offer(c, false, 'kit'); excluded.push(x);
      await db.doc(`sanad_tailored/${x.a.applicationId}`).update({ status, reasons: [reason] });
    }
    await db.doc(`sanad_alloc_runs/${f.ymd}`).set({ state: 'complete' });
    await runDigests({ ...f.deps, runtime: { ...live, dryRun: true } }, { nowMs: f.start, budgetMs: 45_000 });
    const published = (await included.digestRef.get()).data()!;
    assert.deepEqual(published.items.map((i: { allocId: string; n: number }) => [i.allocId, i.n]), [[included.a.allocId, 1]]);
    for (const x of excluded) {
      const a = await f.allocation(x.a.allocId);
      assert.equal(a.state, 'released'); assert.equal(a.releaseReason, 'digest_excluded'); assert(a.digestExclusionReason);
    }
    const day = db.doc(`sanad_alloc_customer_day/${customerDayKey('live', c.convId, f.ymd)}`);
    assert.equal((await day.get()).data()!.reservations, 1);
    await runDigests({ ...f.deps, runtime: { ...live, dryRun: true } }, { nowMs: f.start + 60_000 });
    assert.deepEqual((await included.digestRef.get()).data(), published);
    assert.equal((await day.get()).data()!.reservations, 1);
  });
  await scenario('never-connected allocations use kits; connect copy rides the list once per three days', async db => {
    const f = await dailyFixture(db, '2026-11-23', { realDigests: true }), c = await f.customer();
    const template = await f.offer(c, false, 'kit');
    async function vacancy(id: string) {
      const email = { channel: 'email', disposition: 'email_auto' }, kit = { channel: 'site', disposition: 'kit' };
      await db.doc(`sanad_employers/${id}`).set({ provisional: false });
      await db.doc(`sanad_vacancies/${id}`).set({ ...(await db.doc(`sanad_vacancies/${template.a.vacancyId}`).get()).data(),
        employerId: id, lastSeenMs: f.start, eligibleEmail: true, eligibleKit: true, members: { [`${id}_email`]: email, [`${id}_kit`]: kit } });
      await db.doc(`sanad_postings/${id}_email`).set({ ...email, vacancyId: id, lastSeenMs: f.start, applyEmail: `hr@${id}.test` });
      await db.doc(`sanad_postings/${id}_kit`).set({ ...kit, vacancyId: id, lastSeenMs: f.start, applyUrl: 'https://example.test/apply' });
    }
    await vacancy('synthetic-dual');
    const before = await loadAllocationSnapshot(db, { nowMs: f.start, config: { ...DEFAULT_ALLOC_CONFIG, enabled: true }, policy: DEFAULT_MATCH_POLICY });
    assert.equal(before.profiles.find(p => p.convId === c.convId)!.emailAllowed, false);
    const run = await runAllocation(db, { nowMs: f.start, by: 'test', mode: 'run', trigger: 'admin', budgetMs: 45_000 });
    assert.equal(run.summary?.reserved, 1); assert.equal(run.assignments?.[0].channel, 'kit');
    const prepare: NonNullable<typeof f.deps.prepare> = async (_deps, { allocId }) => {
      const a = await f.allocation(allocId);
      return { ...template.record, allocId, applicationId: a.applicationId, allocVersion: a.version, postingId: a.sourcePostingId, vacancyId: a.vacancyId };
    };
    await runDigests({ ...f.deps, prepare, runtime: { ...live, dryRun: true } }, { nowMs: f.start });
    const digest = (await template.digestRef.get()).data()!;
    assert(digest.items.every((i: { channel: string }) => i.channel === 'kit'));
    assert(digest.gmailReconnect.includes(GMAIL_FIRST_CONNECT)); assert(digest.gmailReconnect.includes('/connect/')); assert(!digest.gmailReconnect.includes('يتجدّد'), 'nothing to renew for somebody who never connected');
    const outbox = () => db.collection('sanad_outbox').where('convId', '==', c.convId).get();
    assert.equal((await outbox()).docs.filter(d => d.data().text?.includes(GMAIL_FIRST_CONNECT)).length, 1);
    const current = (await c.ref.get()).data() as Conversation;
    assert.equal(current.gmailConnectNoticeAtMs != null, true);
    assert.equal(await prepareReconnect(db, current, c.convId, { env, nowMs: current.gmailConnectNoticeAtMs! + 3 * DAY - 1, morning: true }), null);
    assert(await prepareReconnect(db, current, c.convId, { env, nowMs: current.gmailConnectNoticeAtMs! + 3 * DAY, morning: true }));
    await f.summaries();
    assert.equal((await outbox()).docs.filter(d => d.data().text?.includes(GMAIL_FIRST_CONNECT)).length, 1);
    assert.equal((await db.doc(`${OAUTH.tokens}/${c.convId}`).get()).exists, false, 'no invented Gmail grant');
    await db.doc(`${OAUTH.tokens}/${c.convId}`).set({ status: 'connected' });
    await vacancy('synthetic-next');
    const connected = await runAllocation(db, { nowMs: f.start + HOUR, by: 'test', mode: 'run', trigger: 'admin', budgetMs: 45_000 });
    assert.equal(connected.assignments?.[0].channel, 'email', 'newly connected customers use email from the next run');
  });
  await scenario('master age, handoff age and Gmail infra alerts aggregate once, exclude test/sim/controls', async db => {
    const f = await dailyFixture(db), alerts: OpsAlert[] = [], wa: string[] = [];
    const deps: OpsAlertDeps = { db, env: liveEnv, runtime: live, adminIds: async () => [],
      push: async a => { alerts.push(a); }, alertOwner: async text => { wa.push(text); return { ok: true }; } };
    const masters = [];
    for (const type of ['live', 'test', 'sim', 'fresh', 'not_exhausted']) {
      const c = await f.customer(); masters.push(c);
      const offered = { hash: 'synthetic-master', version: 1, sentAtMs: f.start - (type === 'fresh' ? 47 : 49) * HOUR };
      await c.ref.update({ 'state.stage': 'cv_review', 'state.master.status': 'awaiting', 'state.master.offered': offered,
        ...(type === 'sim' ? { transport: 'sim' } : {}) });
      await db.doc(`sanad_cv_masters/${c.convId}`).set({ subjectId: c.subjectId, status: 'awaiting_approval',
        current: { hash: offered.hash, version: offered.version }, pdf: { masterHash: offered.hash } });
      await db.doc(`${MASTER_REMINDER_VERSIONS}/${c.convId}_${offered.hash}`).set({ count: type === 'not_exhausted' ? 2 : 3 });
      if (type === 'test') await db.doc(`sanad_subscriptions/${c.convId}`).update({ test: true });
    }
    const aged = await f.customer();
    await db.doc(`gateway_conversations/${aged.gatewayId}`).update({ 'sanad.owner': 'human', 'sanad.reason': 'handoff',
      'sanad.detail': 'payment', 'sanad.convId': aged.convId, 'sanad.sinceMs': f.start - 25 * HOUR });
    for (let i = 0; i < 5; i++) {
      const c = await f.customer();
      if (i === 3) await db.doc(`sanad_subscriptions/${c.convId}`).update({ test: true });
      if (i === 4) await c.ref.update({ transport: 'sim' });
      await db.doc(`${OAUTH.tokens}/${c.convId}`).set({ kind: 'customer', subjectId: c.subjectId, status: 'connected', generation: 1,
        refreshFailure: { generation: 1, code: i % 2 ? 'kms_unavailable' : 'token_unavailable', firstAtMs: f.start - HOUR, lastAtMs: f.start } });
      await db.doc(`sanad_allocations/ambiguous-${i}`).set({ convId: c.convId, scope: 'live', channel: 'email',
        state: 'authorised', needsReview: true, updatedAtMs: f.start - HOUR - 1 });
    }
    // Resolved and recent ambiguity do not contribute to the count.
    await db.doc('sanad_allocations/resolved').set({ convId: aged.convId, scope: 'live', channel: 'email', state: 'consumed', needsReview: false, updatedAtMs: 1 });
    await db.doc('sanad_allocations/recent').set({ convId: aged.convId, scope: 'live', channel: 'email', state: 'authorised', needsReview: true, updatedAtMs: f.start });
    const run = (over: Partial<OpsAlertDeps> = {}) => runDailyWatchdogs({ ...deps, ...over }, { nowMs: f.start, budgetMs: 30_000 });
    // Isolate these four watchdogs from batch 2's independent zero-allocation alert.
    await db.doc('sanad_config/alloc').update({ enabled: false });
    for (const runtime of [{ ...live, dryRun: true }, { ...live, killed: true }, { ...live, enabled: false }]) await run({ runtime });
    await run({ env });
    assert.equal((await db.doc(`sanad_digest_runs/watchdog_master_age_${f.ymd}`).get()).exists, false);
    await Promise.all([run(), run()]);
    assert.equal(alerts.length, 4); assert.equal(wa.length, 4);
    const alert = (kind: string) => alerts.find(a => a.key === `${kind}_${f.ymd}`)!;
    assert.match(alert('master_age').bodyAr, /العدد: 1/);
    assert(alert('master_age').bodyAr.includes(stalledCustomerRef(masters[0].convId, masters[0].gatewayId)));
    assert.match(alert('handoff_age').bodyAr, /customer_payment: 1/);
    assert.match(alert('gmail_refresh').bodyAr, /العدد: 3/); assert.match(alert('gmail_ambiguous').bodyAr, /العدد: 3/);
    assert(!JSON.stringify(alerts).includes('+201001234567')); assert(!JSON.stringify(alerts).includes('عميل تجريبي'));
    assert.equal((await db.collection('sanad_outbox').count().get()).data().count, 0);
    let scans = 0;
    const noScanDb = new Proxy(db, { get(target, property) {
      if (property === 'collection') return (name: string) => { if (name === 'sanad_subscriptions') scans++; return target.collection(name); };
      const value = Reflect.get(target, property); return typeof value === 'function' ? value.bind(target) : value;
    } });
    await run({ db: noScanDb }); assert.equal(scans, 0); assert.equal(alerts.length, 4);
  });
  await scenario('one persistent refresh outage alerts after two hours; successful refresh clears health', async db => {
    const f = await dailyFixture(db), c = await f.customer(), kek = fakeKek();
    let now = f.start - 2 * HOUR - 1, failed = true;
    const config = readGmailConfig({ ...env, SANAD_GOOGLE_CLIENT_ID: FAKE_CLIENT_ID, SANAD_GOOGLE_CLIENT_SECRET: FAKE_CLIENT_SECRET },
      { kek, fetchImpl: async () => new Response(JSON.stringify(failed ? {} : { access_token: 'synthetic-access' }), { status: failed ? 503 : 200 }) })!;
    await db.doc(`${OAUTH.tokens}/${c.convId}`).set({ ownerId: c.convId, kind: 'customer', subjectId: c.subjectId, status: 'connected',
      generation: 1, subHash: 'synthetic', scopes: [GMAIL_SEND_SCOPE], sealed: await sealSecret(kek, 'synthetic-refresh', tokenAad('gmail_refresh', c.convId)) });
    assert.deepEqual(await refreshGmailAccess({ db, config, now: () => now }, c.convId), { ok: false, code: 'token_unavailable' });
    now = f.start;
    await refreshGmailAccess({ db, config, now: () => now }, c.convId);
    const token = db.doc(`${OAUTH.tokens}/${c.convId}`);
    assert.equal((await token.get()).data()!.refreshFailure.firstAtMs, f.start - 2 * HOUR - 1);
    const kmsConfig = { ...config, kek: { ...kek, id: kek.id, unwrap: async () => { throw Object.assign(new Error('synthetic outage'), { code: 'kms_unavailable' }); } } };
    assert.deepEqual(await refreshGmailAccess({ db, config: kmsConfig, now: () => now }, c.convId), { ok: false, code: 'kms_unavailable' });
    assert.equal((await token.get()).data()!.status, 'connected');
    assert.equal((await token.get()).data()!.refreshFailure.firstAtMs, f.start - 2 * HOUR - 1);
    const alerts: OpsAlert[] = [];
    const deps: OpsAlertDeps = { db, env: liveEnv, runtime: live, adminIds: async () => [], push: async a => { alerts.push(a); }, alertOwner: async () => ({ ok: true }) };
    await runDailyWatchdogs(deps, { nowMs: now, budgetMs: 30_000 });
    await runDailyWatchdogs(deps, { nowMs: now + 60_000, budgetMs: 30_000 });
    assert.equal(alerts.filter(a => a.key === `gmail_refresh_${f.ymd}`).length, 1);
    failed = false;
    assert.equal((await refreshGmailAccess({ db, config, now: () => now }, c.convId)).ok, true);
    assert.equal((await token.get()).data()!.refreshFailure, null);
  });
}
main().catch(error => { console.error(error); process.exitCode = 1; });
