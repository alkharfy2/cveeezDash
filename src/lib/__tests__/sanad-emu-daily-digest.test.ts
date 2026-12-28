import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { cairoAt } from '../sanad/alloc/config';
import { finallyReleased } from '../sanad/alloc/decisions';
import { allocationIdFor, scopedKey, appliedKey } from '../sanad/alloc/keys';
import type { Allocation } from '../sanad/alloc/types';
import { runDigests, type DigestDeps } from '../sanad/daily/digest';
import { stalledCustomerRef } from '../sanad/daily/stalled-alerts';
import { DEFAULT_DAILY_CONFIG, saveDailyConfig } from '../sanad/daily/config';
import { digestIdFor, replyToDigest } from '../sanad/daily/store';
import type { Digest } from '../sanad/daily/types';
import type { TailoredRecord } from '../sanad/cv/application';
import { ensureConversation, readTranscript } from '../sanad/funnel/store';
import { runFunnelTurn } from '../sanad/funnel/runner';
import { conversationIdFor, numberHashFor } from '../sanad/funnel/ids';
import { initialFunnelState } from '../sanad/funnel/engine';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { dispatchSanadOutbox, type DispatchDeps } from '../sanad/gateway/dispatch';
import { recordSanadAck, markSessionInflight } from '../sanad/gateway/acks';
import { gatewayInboundId, gatewayMessageRef } from '../sanad/gateway/ids';
import { DIGEST_CLARIFY, DIGEST_DELAYED_AR } from '../sanad/funnel/copy';
import { replyToDaily } from '../sanad/daily/replies';
import { purgeConversation } from '../sanad/funnel/purge';
import { prepareApplication } from '../sanad/cv/application';
import { validationMaster, validationBrief } from './sanad-cv-validation-helpers';
import { JOB_POST_FIXTURES } from '../sanad/cv/fixtures-posts';
import { tinyPdf } from './sanad-funnel-fixtures';

const ymd = '2026-11-23', nowMs = cairoAt(ymd, '10:00');
const runtime = { enabled: true, killed: false, dryRun: true };
const session = 'synthetic-daily-session';
const env = { NODE_ENV: 'test', SANAD_ENABLED: 'true', SANAD_ID_PEPPER: 'synthetic-daily-pepper-'.repeat(3), SANAD_GATEWAY_SESSIONS: session };
let serial = 0;
async function fixture(db: Firestore) {
  const blobStore = memoryBlobStore(), statuses = new Map<string, TailoredRecord['status']>(), prepared: string[] = [];
  const alerts: { text: string; meta: Parameters<NonNullable<DigestDeps['alertOwner']>>[1] }[] = [];
  const deps: DigestDeps = { db, blobStore, env, runtime, adminIds: async () => [], push: async () => {}, alertOwner: async (text, meta) => {
    const claim = (await db.doc(`sanad_alerts/${meta.ref}`).get()).data();
    assert(claim && claim.sent === false, 'claim must exist before sending');
    alerts.push({ text, meta }); return { ok: true };
  }, prepare: async (_deps, { allocId }) => {
    prepared.push(allocId);
    const a = (await db.doc(`sanad_allocations/${allocId}`).get()).data() as Allocation;
    return { applicationId: a.applicationId, status: statuses.get(allocId) ?? 'ready', contentHash: `synthetic-hash-${allocId}` } as TailoredRecord;
  } };
  await db.doc('sanad_config/daily').set({ ...DEFAULT_DAILY_CONFIG, enabled: true });
  await db.doc(`sanad_alloc_runs/${ymd}`).set({ state: 'complete' });
  async function customer(transport: 'sim' | 'gateway' = 'sim', scope: 'test' | 'live' = 'test') {
    const chatKey = `synthetic-chat-${++serial}`, numberKey = `synthetic-number-${serial}`, convId = conversationIdFor(transport, chatKey, env);
    const base = initialFunnelState({ nowMs: nowMs - 1000, synthetic: true });
    const state = { ...base, stage: 'active' as const, consent: { version: 'test', atMs: nowMs - 1000, inboundId: 'consent', reply: '1' },
      paid: { activationId: 'synthetic-active', by: 'staff', atMs: nowMs - 1000 },
      applyConsent: { version: 'test', atMs: nowMs - 1000, inboundId: 'apply', reply: '1', decision: 'granted' as const } };
    const gatewayId = chatKey; // as in production: the chat is its own key
    await ensureConversation(db, { convId, transport, numberHash: numberHashFor(numberKey, env), nowMs: nowMs - 1000,
      sim: { staffUid: 'synthetic-staff', label: chatKey },
      ...(transport === 'gateway' ? { gateway: { conversationId: gatewayId, session } } : {}) });
    const ref = db.doc(`sanad_conversations/${convId}`);
    await ref.update({ state });
    if (transport === 'gateway') {
      await db.doc(`gateway_conversations/${gatewayId}`).set({ clientPhone: '+201001234567', channel: 'gateway', channelNumberId: session, sanad: {
        owner: 'sanad', seq: 1, reason: 'moderator_transfer', decidedBy: 'staff', sinceMs: nowMs - 1000, protected: true,
      } });
      await db.doc(`gateway_sessions/${session}`).set({ status: 'WORKING' });
      await db.doc(`sanad_gateway_sessions/${session}`).set({ mode: 'transfer_only' });
    }
    const allocations: Allocation[] = [];
    async function item(channel: 'email' | 'kit' = 'email', status: TailoredRecord['status'] = 'ready') {
      const vacancyId = `synthetic-vacancy-${++serial}`, employerId = `synthetic-employer-${serial}`, sourcePostingId = `synthetic-post-${serial}`;
      const allocId = allocationIdFor(scope, convId, vacancyId);
      const a: Allocation = { allocId, convId, scope, vacancyId, employerId, vacancyEmployerId: employerId, roleId: 'acc_general', track: 'accounting',
        sourcePostingId, sourcePostingUpdatedAtMs: nowMs, channel, applyInbox: channel === 'email' ? 'hr@example.test' : null,
        inboxKey: null, needsApproval: false, score: 90, tieBreak: 'test', policyVersion: 'test', runId: 'test',
        state: 'reserved', version: 1, applicationId: `${allocId}_v1`, digestYmd: ymd, ackDeadlineMs: cairoAt(ymd, '13:00'),
        approvalDeadlineMs: channel === 'email' ? cairoAt(ymd, '17:00') : null,
        deliverDeadlineMs: channel === 'kit' ? cairoAt('2026-11-24', '00:00') : null, digestDeliveredAtMs: null,
        approvedAtMs: null, approvalMode: null, authorisedAtMs: null, authFence: 0, authLeaseUntilMs: null, authOwner: null,
        consumedAtMs: null, sendRef: null, deliveredAtMs: null, deliveryRef: null, submission: null, outcomes: {}, needsReview: false,
        releasedAtMs: null, releaseReason: null, history: [], createdAtMs: nowMs, updatedAtMs: nowMs };
      const batch = db.batch();
      batch.set(db.doc(`sanad_allocations/${allocId}`), a);
      batch.set(db.doc(`sanad_postings/${sourcePostingId}`), { title: 'محاسب تجريبي', employerName: 'جهة تجريبية', city: 'القاهرة' });
      batch.set(db.doc(`sanad_vacancies/${vacancyId}`), { confidential: false });
      batch.set(db.doc(`sanad_employers/${employerId}`), { provisional: false });
      batch.set(db.doc(`sanad_alloc_vacancy/${scopedKey(scope, vacancyId)}`), { holders: { [allocId]: { convId, state: 'reserved', atMs: nowMs } } });
      batch.set(db.doc(`sanad_alloc_employer/${scopedKey(scope, employerId)}`), {
        roles: { acc_general: [{ allocId, convId, state: 'reserved', atMs: nowMs }] },
        applied: { [appliedKey(convId, 'acc_general')]: { lastAtMs: null, activeAllocIds: [allocId] } },
      });
      await batch.commit(); statuses.set(allocId, status); allocations.push(a); return a;
    }
    const digestRef = db.doc(`sanad_digests/${digestIdFor(convId, ymd)}`);
    const gateway = transport === 'gateway' ? { gatewayConversationId: gatewayId, session, workId: null, messageDocId: null, storedFileId: null } : undefined;
    return { convId, ref, digestRef, gatewayId, item, allocations,
      digest: async () => (await digestRef.get()).data() as Digest,
      send: (text: string, atMs = nowMs + 60_000, quotedRef?: string) => runFunnelTurn({ db, blobStore, env, runtime, nowMs: atMs }, {
        transport, chatKey, numberKey, gateway, input: { kind: 'inbound', adLead: false, message: {
          id: `synthetic-inbound-${++serial}`, atMs, kind: 'text', text, file: null, ...(quotedRef ? { quotedRef } : {}),
        } },
      }),
    };
  }
  return { db, blobStore, deps, statuses, prepared, alerts, customer, run: (opts = {}) => runDigests(deps, { nowMs, ...opts }) };
}
async function scenario(label: string, test: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
  const projectId = `demo-daily-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId), db = getFirestore(app);
  try { await test(await fixture(db)); console.log(`✓ ${label}`); } finally { await deleteApp(app); }
}
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped daily digest emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  await scenario('system translation skip alerts the owner once with a safe id and test marker', async f => {
    f.deps.runtime = { ...runtime, dryRun: false };
    await f.db.doc('sanad_config/daily').update({ testScope: true });
    const c = await f.customer('gateway', 'test'); await c.item('email', 'needs_translation');
    await f.run(); await f.run({ nowMs: nowMs + 5 * 60_000 });
    assert.equal((await c.digest()).reason, 'awaiting_translation');
    assert.equal(f.alerts.length, 1);
    const gatewayChat = (await f.db.doc(`sanad_conversations/${c.convId}`).get()).data()?.gateway?.conversationId;
    const ref = stalledCustomerRef(c.convId, gatewayChat); assert(!ref.startsWith('gateway'), ref);
    assert.equal(stalledCustomerRef('gateway_Abcd1234zz', 'gw_s_201000000207'), '…0207');
    assert.equal(stalledCustomerRef('gateway_Abcd1234zz'), 'Abcd1234');
    assert.equal(f.alerts[0].text, `⚠️ سند 🧪: قايمة النهارده ماطلعتش لمشترك (${ref})\nالسبب: مستني ترجمة السيرة\nافتح «متابعة اليوم»: https://dash.cveeez.net/dashboard/sanad/daily`);
    const rows = await f.db.collection('sanad_alerts').get(); assert.equal(rows.size, 1);
    assert.equal(rows.docs[0].id, `daily_stalled_${c.convId}_${ymd}`);
    const alert = rows.docs[0].data();
    // retryAtMs is null after a delivered alert; only a definite send failure schedules a retry.
    assert.deepEqual(Object.keys(alert).sort(), ['kind', 'ymd', 'convId', 'reason', 'atMs', 'sent', 'retryAtMs'].sort());
    assert.equal(alert.retryAtMs, null); assert.equal(alert.sent, true); assert.equal(alert.reason, 'awaiting_translation');
  });
  await scenario('allocated jobs with no ready items alert, while no allocations produce no alert', async f => {
    f.deps.runtime = { ...runtime, dryRun: false };
    await f.customer('gateway', 'live'); await f.run();
    assert.equal(f.alerts.length, 0);
    const c = await f.customer('gateway', 'live'); await c.item('email', 'blocked');
    await f.run(); await f.run();
    assert.equal((await c.digest()).reason, 'no_ready_items'); assert.equal(f.alerts.length, 1);
    assert(f.alerts[0].text.includes('السبب: مفيش وظائف جاهزة'));
  });
  for (const reason of ['stopped', 'not_opted_in'] as const) await scenario(`${reason} is a customer choice and never alerts`, async f => {
    f.deps.runtime = { ...runtime, dryRun: false };
    const c = await f.customer('gateway', 'live'); await c.item();
    await c.ref.update(reason === 'stopped' ? { 'state.stage': 'stopped', 'state.stoppedAtMs': nowMs } : { 'state.consent': null });
    await f.run();
    assert.equal((await c.digest()).reason, reason); assert.equal(f.alerts.length, 0);
    assert.equal((await f.db.collection('sanad_alerts').get()).size, 0);
  });
  await scenario('preparation failures on consecutive ticks share one alert claim with a later system skip', async f => {
    f.deps.runtime = { ...runtime, dryRun: false };
    const c = await f.customer('gateway', 'live'); await c.item('email', 'needs_translation');
    const prepare = f.deps.prepare!;
    f.deps.prepare = async () => { throw new Error('synthetic preparation failure'); };
    assert.equal((await f.run()).failed, 1);
    assert.equal((await f.run({ nowMs: nowMs + 5 * 60_000 })).failed, 1);
    assert.equal(f.alerts.length, 1); assert(f.alerts[0].text.includes('حصل عطل في تجهيز القايمة'));
    assert(!f.alerts[0].text.includes('🧪'));
    f.deps.prepare = prepare; await f.run({ nowMs: nowMs + 10 * 60_000 });
    assert.equal((await c.digest()).reason, 'awaiting_translation'); assert.equal(f.alerts.length, 1);
    const alert = (await f.db.doc(`sanad_alerts/daily_stalled_${c.convId}_${ymd}`).get()).data();
    assert.equal(alert?.reason, 'preparation_failed'); assert.equal(alert?.sent, true);
  });
  for (const throws of [false, true]) await scenario(`failed owner send (${throws ? 'throws: ambiguous, never retried' : 'returns failure: definite, retried once after 5 minutes'})`, async f => {
    f.deps.runtime = { ...runtime, dryRun: false };
    const c = await f.customer('gateway', 'live'); await c.item();
    f.deps.prepare = async () => { throw new Error('synthetic preparation failure'); };
    let attempts = 0;
    f.deps.alertOwner = async () => {
      attempts++;
      if (throws) throw new Error('synthetic sender failure');
      return { ok: false, reason: 'send_failed' };
    };
    await f.run(); await f.run();
    assert.equal(attempts, 1, 'the same tick window never re-sends');
    assert.equal((await f.db.doc(`sanad_alerts/daily_stalled_${c.convId}_${ymd}`).get()).data()?.sent, false);
    await f.run({ nowMs: nowMs + 6 * 60_000 });
    assert.equal(attempts, throws ? 1 : 2, throws ? 'an ambiguous send keeps its claim' : 'a definite failure retries after its retryAtMs');
  });
  await scenario('allocation delay alerts once for the day after 60 minutes, never at 30 minutes', async f => {
    f.deps.runtime = { ...runtime, dryRun: false };
    await f.db.doc('sanad_config/daily').update({ digestAtLocal: '09:00' });
    await f.db.doc(`sanad_alloc_runs/${ymd}`).set({ state: 'partial', summary: { profiles: { live: 0, test: 1 } } });
    assert.equal((await f.run({ nowMs: cairoAt(ymd, '09:30') })).status, 'allocation_pending');
    assert.equal(f.alerts.length, 0); assert.equal((await f.db.collection('sanad_alerts').get()).size, 0);
    const ticks = await Promise.all([f.run({ nowMs: cairoAt(ymd, '10:01') }), f.run({ nowMs: cairoAt(ymd, '10:01') })]);
    assert(ticks.every(tick => tick.status === 'allocation_pending'));
    await f.run({ nowMs: cairoAt(ymd, '10:06') });
    assert.equal(f.alerts.length, 1); assert(f.alerts[0].text.includes('🧪'));
    assert(f.alerts[0].text.includes('توزيع الوظائف متأخر أكتر من ساعة'));
    const alert = (await f.db.doc(`sanad_alerts/daily_alloc_pending_${ymd}`).get()).data();
    assert.equal(alert?.convId, undefined); assert.equal(alert?.kind, 'daily_alloc_pending'); assert.equal(alert?.sent, true);
  });
  for (const guard of ['sim', 'dryRun', 'daily_disabled', 'runtime_disabled', 'killed', 'holiday'] as const) {
    await scenario(`${guard} suppresses owner alerts for skips and preparation failures`, async f => {
      f.deps.runtime = { enabled: guard !== 'runtime_disabled', killed: guard === 'killed', dryRun: guard === 'dryRun' };
      if (guard === 'daily_disabled') await f.db.doc('sanad_config/daily').update({ enabled: false });
      const c = await f.customer(guard === 'sim' ? 'sim' : 'gateway', 'live'); await c.item('email', 'needs_translation');
      const opts = guard === 'holiday' ? { holidays: new Set([ymd]) } : {};
      await f.run(opts);
      await c.digestRef.delete();
      f.deps.prepare = async () => { throw new Error('synthetic preparation failure'); };
      await f.run(opts);
      assert.equal(f.alerts.length, 0); assert.equal((await f.db.collection('sanad_alerts').get()).size, 0);
      // An explicit sim run bypasses day/config/allocation gates but must still never alert.
      if (guard === 'sim') await f.run({ onlyConvId: c.convId });
      else {
        await f.db.doc(`sanad_alloc_runs/${ymd}`).set({ state: 'failed' });
        await f.run({ ...opts, nowMs: cairoAt(ymd, '11:00') });
      }
      assert.equal(f.alerts.length, 0); assert.equal((await f.db.collection('sanad_alerts').get()).size, 0);
    });
  }
  await scenario('a ready digest makes no alert reads or writes', async f => {
    f.deps.runtime = { ...runtime, dryRun: false };
    const c = await f.customer('gateway', 'live'); await c.item();
    const db = new Proxy(f.db, { get(target, key) {
      if (key === 'doc') return (path: string) => { assert(!path.startsWith('sanad_alerts/')); return target.doc(path); };
      if (key === 'collection') return (path: string) => { assert.notEqual(path, 'sanad_alerts'); return target.collection(path); };
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } });
    assert.equal((await runDigests({ ...f.deps, db }, { nowMs })).queued, 1);
    assert.equal(f.alerts.length, 0);
  });
  for (const enabled of [true, false]) await scenario(`shared policy reads are ${enabled ? 'one' : 'zero'} per run with autopilot ${enabled ? 'enabled' : 'disabled'}`, async f => {
    await f.db.doc('sanad_config/daily').update({ autopilotEnabled: enabled });
    for (let n = 0; n < 3; n++) {
      const c = await f.customer(); await c.item();
      // Leave delivery for a later tick so this measures only builder policy reads.
      await c.ref.update({ lease: { owner: 'synthetic-busy-turn', untilMs: nowMs + 600_000 } });
    }
    let policyReads = 0, subscriptionReads = 0;
    const db = new Proxy(f.db, { get(target, key) {
      if (key === 'doc') return (path: string) => {
        if (path === 'sanad_config/match') policyReads++;
        if (path.startsWith('sanad_subscriptions/')) subscriptionReads++;
        return target.doc(path);
      };
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } });
    const result = await runDigests({ ...f.deps, db }, { nowMs });
    assert.equal(result.built, 3); assert.equal(policyReads, enabled ? 1 : 0);
    assert.equal(subscriptionReads, enabled ? 3 : 0);
  });
  await scenario('delayed final preparation exhausts budget without publishing an incomplete customer digest', async f => {
    const c = await f.customer(); await c.item();
    const prepare = f.deps.prepare!, realNow = Date.now;
    let clockMs = realNow();
    f.deps.prepare = async (...args) => { const record = await prepare(...args); clockMs += 1001; return record; };
    Date.now = () => clockMs;
    try {
      const result = await f.run({ budgetMs: 1000 });
      assert.equal(result.status, 'partial'); assert.equal(result.prepared, 1); assert.equal(result.built, 0);
    } finally { Date.now = realNow; }
    assert(!(await c.digestRef.get()).exists);
    assert.equal((await f.db.collection('sanad_outbox').get()).size, 0);
    assert.equal((await f.db.collection('sanad_digest_builds').get()).size, 0);
    f.deps.prepare = prepare;
    await f.run(); assert.equal((await c.digest()).items.length, 1);
  });
  await scenario('off config is one read and zero writes; config save is audited', async f => {
    await f.db.doc('sanad_config/daily').set({ enabled: false });
    let reads = 0;
    const db = new Proxy(f.db, { get(target, key) {
      if (key === 'doc') return (path: string) => { assert.equal(path, 'sanad_config/daily'); reads++; return target.doc(path); };
      throw new Error('Off tick touched another database operation');
    } });
    assert.equal((await runDigests({ ...f.deps, db }, { nowMs })).status, 'daily_disabled'); assert.equal(reads, 1);
    assert((await saveDailyConfig(f.db, { enabled: true }, { by: 'staff', nowMs })).ok);
    assert.equal((await f.db.collection('sanad_config_audit').get()).size, 1);
  });
  await scenario('waits for allocation completion and Cairo time; Friday and holidays stay inert', async f => {
    const c = await f.customer(); await c.item();
    for (const state of [null, 'leased', 'partial', 'failed']) {
      if (state) await f.db.doc(`sanad_alloc_runs/${ymd}`).set({ state }); else await f.db.doc(`sanad_alloc_runs/${ymd}`).delete();
      assert.equal((await f.run()).status, 'allocation_pending');
    }
    await f.db.doc(`sanad_alloc_runs/${ymd}`).set({ state: 'complete' });
    assert.equal((await f.run({ nowMs: cairoAt(ymd, '08:59') })).status, 'too_early');
    assert.equal((await f.run({ nowMs: cairoAt('2026-11-27', '10:00') })).status, 'not_a_working_day');
    assert.equal((await f.run({ holidays: new Set([ymd]) })).status, 'not_a_working_day');
    assert.equal(f.prepared.length, 0); assert(!(await c.digestRef.get()).exists);
  });
  await scenario('concurrent runs build once; simulator transcript commits delivery atomically', async f => {
    const c = await f.customer(); await c.item(); await c.item('kit');
    await Promise.all([f.run(), f.run()]); await f.run();
    const d = await c.digest(); assert.equal(d.items.length, 2); assert.equal(d.status, 'built'); assert(d.deliveredAtMs);
    for (const item of d.items) assert.equal(item.contentHash, `synthetic-hash-${item.allocId}`);
    const messages = await readTranscript(f.db, c.convId); assert.equal(messages.length, 1); assert(messages[0].text.startsWith('وظايف النهارده (2):'));
    assert.equal((await f.db.collection('sanad_digests').get()).size, 1);
    const original = JSON.stringify(d.items); await c.item(); await f.run(); assert.equal(JSON.stringify((await c.digest()).items), original);
    for (const item of d.items) assert.equal((await f.db.doc(`sanad_allocations/${item.allocId}`).get()).data()?.digestDeliveredAtMs, d.deliveredAtMs);
  });
  await scenario('a busy funnel resumes the immutable digest without preparing or queuing twice', async f => {
    const c = await f.customer(); await c.item();
    await c.ref.update({ lease: { owner: 'synthetic-busy-turn', untilMs: nowMs + 600_000 } });
    await f.run(); assert.equal((await c.digest()).turnCommittedAtMs, undefined); assert.equal(f.prepared.length, 1);
    await c.ref.update({ lease: null }); await f.run(); await f.run();
    assert.equal(f.prepared.length, 1); assert.equal((await readTranscript(f.db, c.convId)).length, 1);
  });
  await scenario('maxItems and exhausted time budget bound preparations without publishing an incomplete mapping', async f => {
    const c = await f.customer(); for (let n = 0; n < 5; n++) await c.item();
    assert.equal((await f.run({ budgetMs: 0 })).status, 'partial'); assert.equal(f.prepared.length, 0); assert(!(await c.digestRef.get()).exists);
    await f.db.doc('sanad_config/daily').update({ maxItems: 2 }); await f.run();
    assert.equal(f.prepared.length, 2); assert.equal((await c.digest()).items.length, 2);
  });
  await scenario('one run prepares at most 200 items; later ticks finish the remaining customers', async f => {
    const customers = await Promise.all(Array.from({ length: 21 }, () => f.customer()));
    for (const c of customers) await Promise.all(Array.from({ length: 10 }, () => c.item()));
    const first = await f.run(); assert(first.prepared <= 200); assert(first.prepared > 0);
    for (let n = 0; n < 5 && (await f.db.collection('sanad_digests').get()).size < 21; n++) await f.run();
    assert.equal((await f.db.collection('sanad_digests').get()).size, 21);
    for (const c of customers) assert.equal((await c.digest()).items.length, 10);
  });
  await scenario('only ready and needs_review appear; confidential labels and test scope are respected', async f => {
    const c = await f.customer(); await c.item('email', 'ready'); const hidden = await c.item('kit', 'needs_review');
    for (const status of ['blocked', 'needs_answer', 'needs_translation', 'stale'] as const) await c.item('email', status);
    await f.db.doc(`sanad_vacancies/${hidden.vacancyId}`).update({ confidential: true });
    await f.db.doc('sanad_config/daily').update({ testScope: false }); await f.run(); assert(!(await c.digestRef.get()).exists);
    await f.db.doc('sanad_config/daily').update({ testScope: true }); await f.run();
    const d = await c.digest(); assert.equal(d.items.length, 2); assert.equal(f.prepared.length, 6);
    assert.equal(d.items.find(i => i.allocId === hidden.allocId)?.employerLabel, 'جهة سرية');
    // DECISIONS #90 batch 4: an item left out of a sealed list is released and refunded, never stranded.
    const included = new Set(d.items.map(i => i.allocId));
    for (const a of c.allocations) {
      const row = (await f.db.doc(`sanad_allocations/${a.allocId}`).get()).data();
      assert.equal(row?.state, included.has(a.allocId) ? 'reserved' : 'released');
      if (!included.has(a.allocId)) assert.equal(row?.releaseReason, 'digest_excluded');
    }
  });
  await scenario('STOP, handoff and erasure skip with reasons and no proactive reply', async f => {
    for (const reason of ['stopped', 'handoff', 'erased'] as const) {
      const c = await f.customer(); await c.item();
      await c.ref.update(reason === 'stopped' ? { 'state.stage': 'stopped', 'state.stoppedAtMs': nowMs }
        : reason === 'erased' ? { 'state.stage': 'erased', 'state.erasureRequestedAtMs': nowMs }
          : { 'state.owner': 'human' });
      await f.run(); assert.equal((await c.digest()).status, 'skipped'); assert.equal((await c.digest()).reason, reason);
      assert.equal((await readTranscript(f.db, c.convId)).length, 0);
    }
  });
  await scenario('#75 a missing master translation is requested once per customer run, then the item is prepared again', async f => {
    const calls: { convId: string; lang: string }[] = []; let approve = true;
    const basePrepare = f.deps.prepare!;
    f.deps.prepare = async (deps, input) => {
      const record = await basePrepare(deps, input);
      return f.statuses.get(input.allocId) === 'needs_translation' ? { ...record, translationLang: 'en' } : record;
    };
    f.deps.ensureTranslation = async (_deps, input) => {
      calls.push(input);
      if (approve) for (const [id, s] of f.statuses) if (s === 'needs_translation') f.statuses.set(id, 'needs_review');
      return approve ? { approved: true, outcome: 'auto_approved' } : { approved: false, outcome: 'checks_failed' };
    };
    const c = await f.customer(); await c.item('email', 'needs_translation'); await c.item('kit', 'needs_translation');
    await f.run();
    assert.deepEqual(calls, [{ convId: c.convId, lang: 'en' }]);
    assert.equal(f.prepared.length, 3, 'the item that triggered the translation is prepared again after approval');
    assert.equal((await c.digest()).items.length, 2); assert.equal((await c.digest()).awaitingTranslation, undefined);
    approve = false; calls.length = 0;
    const d = await f.customer(); await d.item('email', 'needs_translation'); await d.item('kit', 'needs_translation');
    await f.run();
    assert.deepEqual(calls, [{ convId: d.convId, lang: 'en' }], 'one request per customer run, not per item');
    const skipped = await d.digest();
    assert.equal(skipped.items.length, 0); assert.equal(skipped.awaitingTranslation, true);
    assert.equal(skipped.status, 'skipped'); assert.equal(skipped.reason, 'awaiting_translation');
  });
  await scenario('gateway STOP racing preparation and a changed allocation version cannot queue stale content', async f => {
    const c = await f.customer('gateway', 'live'), a = await c.item();
    const prepare = f.deps.prepare!;
    f.deps.prepare = async (...args) => {
      const result = await prepare(...args);
      await f.db.doc(`gateway_conversations/${c.gatewayId}`).update({ 'sanad.stopInboundAtMs': nowMs });
      return result;
    };
    await f.run(); assert.equal((await c.digest()).status, 'skipped'); assert.equal((await c.digest()).reason, 'gateway_control');
    assert.equal((await f.db.collection('sanad_outbox').get()).size, 0);
    const changed = await f.customer(); const original = await changed.item();
    f.deps.prepare = async (...args) => {
      const result = await prepare(...args);
      await f.db.doc(`sanad_allocations/${original.allocId}`).update({ applicationId: `${original.allocId}_v2`, version: 2 });
      return result;
    };
    await f.run(); assert.equal((await changed.digest()).items.length, 0);
    assert.equal((await changed.digest()).reason, 'no_ready_items');
    assert.equal((await f.db.doc(`sanad_allocations/${a.allocId}`).get()).data()?.approvedAtMs, null);
  });
  await scenario('numbers bind to stored application IDs, duplicates are harmless; invalid lists approve nothing', async f => {
    const c = await f.customer(); for (let n = 0; n < 3; n++) await c.item(); await f.run();
    const d = await c.digest(); const extra = await c.item();
    const invalid = await c.send('1 4'); assert(invalid.status === 'ok'); assert(invalid.replies[0].kind === 'text' && invalid.replies[0].text.includes('تقصد'));
    assert.equal((await f.db.doc(`sanad_allocations/${d.items[0].allocId}`).get()).data()?.approvedAtMs, null);
    const answer = await c.send('١، ٣ ٣'); assert(answer.status === 'ok'); assert.deepEqual(answer.replies, [{ kind: 'text', text: 'تمام ✅ هقدّم على: 1، 3. هبعتلك ملخص الساعة 7 بالليل.\n🧪 (اختبار: الإيميل هيروح لصندوق فريق سند، مش للشركة)' }]);
    for (const item of d.items) assert.equal((await f.db.doc(`sanad_allocations/${item.allocId}`).get()).data()?.approvedAtMs !== null, [1, 3].includes(item.n));
    assert.equal((await f.db.doc(`sanad_allocations/${extra.allocId}`).get()).data()?.approvedAtMs, null);
    await c.send('1 3');
    assert.equal((await f.db.doc(`sanad_allocations/${d.items[0].allocId}`).get()).data()?.history.length, 1, 'repeat approval does not repeat history');
  });
  await scenario('all selects email and kits; none releases every open stored item', async f => {
    const all = await f.customer(); await all.item(); await all.item('kit'); await f.run(); await all.send('كله');
    for (const a of all.allocations) assert((await f.db.doc(`sanad_allocations/${a.allocId}`).get()).data()?.approvedAtMs);
    const c = await f.customer(); await c.item(); await c.item('kit'); await f.run();
    const answer = await c.send('ولا واحدة'); assert(answer.status === 'ok'); assert.deepEqual(answer.replies, [{ kind: 'text', text: 'تمام، مش هقدّم على حاجة النهارده.' }]);
    for (const a of c.allocations) { const row = (await f.db.doc(`sanad_allocations/${a.allocId}`).get()).data(); assert.equal(row?.state, 'released'); assert.equal(row?.releaseReason, 'declined'); }
  });
  for (const [name, quoted, approve] of [
    ['quoted yesterday digest item one clarifies without approving either delivered list', 'yesterday', false],
    ['quoted today digest item one approves only the chosen item from today', 'today', true],
    ['unquoted item one keeps approving today with two delivered digests', 'unquoted', true],
    ['unknown quoted message item one clarifies without approving today', 'unknown', false],
  ] as const) await scenario(name, async f => {
    const c = await f.customer(); const today = await c.item(); await f.run();
    const digest = await c.digest(), yesterday = await c.item();
    const oldDay = '2026-11-22', oldAtMs = cairoAt(oldDay, '09:10');
    const oldRef = gatewayMessageRef(session, 'true_201555555555@c.us_yesterday-key', env);
    const todayRef = gatewayMessageRef(session, 'today-key', env);
    await f.db.doc(`sanad_allocations/${yesterday.allocId}`).update({ digestYmd: oldDay, digestDeliveredAtMs: oldAtMs });
    await f.db.doc(`sanad_allocations/${today.allocId}`).update({ digestDeliveredAtMs: nowMs });
    await f.db.doc(`sanad_digests/${digestIdFor(c.convId, oldDay)}`).set({ ...digest, ymd: oldDay,
      createdAtMs: oldAtMs, turnCommittedAtMs: oldAtMs, deliveredAtMs: oldAtMs, messageRef: oldRef,
      items: [{ ...digest.items[0], allocId: yesterday.allocId, applicationId: yesterday.applicationId }] });
    await c.digestRef.update({ deliveredAtMs: nowMs, messageRef: todayRef });
    const ref = quoted === 'yesterday' ? oldRef : quoted === 'today' ? todayRef
      : quoted === 'unknown' ? gatewayMessageRef(session, 'not-a-list', env) : undefined;
    const answer = await c.send('1', nowMs + 60_000, ref);
    assert(answer.status === 'ok');
    if (!approve) assert.deepEqual(answer.replies, [{ kind: 'text', text: DIGEST_CLARIFY }]);
    assert.equal((await f.db.doc(`sanad_allocations/${today.allocId}`).get()).data()?.approvedAtMs !== null, approve);
    assert.equal((await f.db.doc(`sanad_allocations/${yesterday.allocId}`).get()).data()?.approvedAtMs, null);
  });
  await scenario('quoted old digest all none and cancel never mutate today allocations', async f => {
    const c = await f.customer(); const a = await c.item(); await f.run();
    const oldRef = gatewayMessageRef(session, 'old-digest-key', env), digest = await c.digest();
    await f.db.doc(`sanad_digests/${digestIdFor(c.convId, '2026-11-22')}`).set({ ...digest,
      ymd: '2026-11-22', deliveredAtMs: nowMs - 86_400_000, messageRef: oldRef });
    for (const text of ['كله', 'لا', 'الغي 1']) {
      assert.equal(await replyToDaily(f.db, c.convId, text, { nowMs, inboundAtMs: nowMs,
        inboundId: 'synthetic-quoted-control', quotedRef: oldRef }), DIGEST_CLARIFY);
      assert.equal((await f.db.doc(`sanad_allocations/${a.allocId}`).get()).data()?.state, 'reserved');
      assert.equal((await f.db.doc(`sanad_allocations/${a.allocId}`).get()).data()?.approvedAtMs, null);
    }
  });
  await scenario('deadline refusal is honest; tomorrow cannot approve yesterday; unknown counter applies', async f => {
    const c = await f.customer(); await c.item(); await f.run();
    const late = await c.send('1', cairoAt(ymd, '17:01')); assert(late.status === 'ok'); assert.deepEqual(late.replies, [{ kind: 'text', text: 'رقم 1 خلص ميعاده' }]);
    const tomorrow = await c.send('1', cairoAt('2026-11-24', '10:00')); assert(tomorrow.status === 'ok'); assert(tomorrow.replies[0].kind === 'text' && tomorrow.replies[0].text.includes('تقصد'));
    const fresh = await f.customer(); const noDigest = await fresh.send('1'); assert(noDigest.status === 'ok'); assert.equal(noDigest.state.unknownCount, 1);
    const second = await fresh.send('1'); assert(second.status === 'ok'); assert.equal(second.state.owner, 'human');
    const stale = await replyToDigest(f.db, c.convId, { kind: 'all' }, { nowMs: cairoAt('2026-11-24', '10:00'), inboundAtMs: nowMs }); assert.equal(stale.kind, 'clarify');
  });
  await scenario('gateway digest is proactive, passes dry opt-in guards; delivery ack is idempotent', async f => {
    const c = await f.customer('gateway', 'live'); await c.item(); await f.run();
    const outbox = await f.db.collection('sanad_outbox').where('convId', '==', c.convId).get(); assert.equal(outbox.size, 1);
    const entry = outbox.docs[0]; assert.equal(entry.data().kind, 'proactive'); assert.equal(entry.data().digestId, c.digestRef.id);
    assert.equal((await c.digest()).deliveredAtMs, undefined);
    let sends = 0, claims = 0, mirrored = 0;
    const dispatch: DispatchDeps = { db: f.db, env, now: () => nowMs + 60_000, sleep: async () => {}, runtimeFresh: async () => runtime,
      send: async () => { sends++; throw new Error('Dry test called transport'); },
      claimSlot: async () => { claims++; throw new Error('Dry test claimed quota'); },
      recordSuccess: async () => {}, recordFailure: async () => {}, mirror: async () => { mirrored++; } };
    const result = await dispatchSanadOutbox(dispatch, { gatewayConversationId: c.gatewayId });
    assert.equal(result.dryRun, 1); assert.equal(sends, 0); assert.equal(claims, 0); assert.equal(mirrored, 1);
    const prod = await f.customer('gateway', 'live'); await prod.item(); await f.run();
    const prodResult = await dispatchSanadOutbox({ ...dispatch, env: { ...env, NODE_ENV: 'production' },
      runtimeFresh: async () => ({ ...runtime, dryRun: false }) }, { gatewayConversationId: prod.gatewayId });
    assert.equal(prodResult.dryRun, 1); assert.equal(sends, 0); assert.equal(claims, 0); assert.equal(mirrored, 2);
    const providerMessageId = 'synthetic-delivery-id';
    await f.db.doc(`sanad_outbox_acks/${gatewayInboundId(session, providerMessageId, env)}`).set({ entryId: entry.id, session, level: 0, levelAtMs: nowMs, history: [] });
    const ack = (level: 1 | 2 | 3, atMs: number) => recordSanadAck({ db: f.db, env }, { session, providerMessageId, level, atMs });
    await ack(1, nowMs + 60_000); assert.equal((await c.digest()).deliveredAtMs, undefined);
    await Promise.all([ack(2, nowMs + 61_000), ack(2, nowMs + 61_000)]);
    await ack(3, nowMs + 62_000); assert.equal((await c.digest()).deliveredAtMs, nowMs + 61_000);
    const row = (await f.db.doc(`sanad_allocations/${c.allocations[0].allocId}`).get()).data(); assert.equal(row?.digestDeliveredAtMs, nowMs + 61_000);
    // Removing consent fails the existing proactive opt-in check even in dry mode.
    const refused = await f.customer('gateway', 'live'); await refused.item(); await f.run(); await refused.ref.update({ 'state.consent': null });
    const denied = await dispatchSanadOutbox(dispatch, { gatewayConversationId: refused.gatewayId }); assert.equal(denied.cancelled, 1); assert.equal(mirrored, 2);
    assert.equal((await refused.digest()).status, 'skipped');
    const disabled = await f.customer('gateway', 'live'); await disabled.item(); await f.run();
    await f.db.doc('sanad_config/daily').update({ enabled: false });
    assert.equal((await dispatchSanadOutbox(dispatch, { gatewayConversationId: disabled.gatewayId })).cancelled, 1);
    assert.equal((await disabled.digest()).reason, 'daily_disabled');
  });
  await scenario('a colleague who writes to a subscriber holds the chat, not the list (#180)', async f => {
    const live = { ...env, NODE_ENV: 'production', SANAD_DRY_RUN: 'false' };
    f.deps.env = live; f.deps.runtime = { ...runtime, dryRun: false };
    await f.db.doc('sanad_config/runtime').set({ dryRun: false });
    type Customer = Awaited<ReturnType<typeof f.customer>>;
    const gateway = (c: Customer) => f.db.doc(`gateway_conversations/${c.gatewayId}`);
    const staffWrote = (c: Customer, more = {}) => gateway(c).update({ 'sanad.owner': 'human', 'sanad.reason': 'human_reply', 'sanad.decidedBy': 'phone',
      'sanad.handoffOrigin': 'staff', 'sanad.sinceMs': nowMs - 30 * 60_000, 'sanad.lastStaffMessageAtMs': nowMs - 30 * 60_000, 'sanad.seq': 8, ...more });
    const outbox = async (c: Customer) => (await f.db.collection('sanad_outbox').where('gatewayConversationId', '==', c.gatewayId).get()).docs.map(d => d.data());
    // Dec 28: a question from the staff at 09:05, the list due at 09:30. The old payment hand-off beside it ended when they subscribed.
    const c = await f.customer('gateway', 'live'); await c.item('kit');
    await staffWrote(c, { 'sanad.handoff': { reason: 'payment', priority: 'high', atMs: nowMs - 86_400_000, status: 'routed', claim: true },
      escalated: true, escalationReason: 'sanad:human_request' });
    await f.run();
    assert.equal((await c.digest()).status, 'built'); assert((await c.digest()).turnCommittedAtMs);
    let g = (await gateway(c).get()).data()!;
    assert.deepEqual([g.sanad.owner, g.sanad.decidedBy, g.sanad.seq, g.escalated], ['sanad', 'sanad-daily-list', 9, true]);
    const sent = await outbox(c); assert.equal(sent.length, 1, 'the list, and nothing about the return'); assert.equal(sent[0].digestId, c.digestRef.id); assert.equal(sent[0].ownerSeq, 9);
    // The customer wrote meanwhile, so the funnel knows about the colleague too.
    const synced = await f.customer('gateway', 'live'); await synced.item('kit'); await staffWrote(synced);
    await synced.ref.update({ 'state.owner': 'human', 'state.handoff': { reason: 'moderator', atMs: nowMs - 1000, inboundId: null, resumeStage: 'active' } });
    await f.run(); assert.equal((await synced.digest()).status, 'built'); assert.equal((await outbox(synced)).length, 1);
    assert.deepEqual([(await synced.ref.get()).data()!.state.owner, (await synced.ref.get()).data()!.state.handoff], ['sanad', null]);
    // Written while the list was being prepared.
    const racing = await f.customer('gateway', 'live'); await racing.item('kit'); const prepare = f.deps.prepare!;
    f.deps.prepare = async (...args) => { const done = await prepare(...args); await staffWrote(racing); return done; };
    await f.run(); f.deps.prepare = prepare; assert.equal((await outbox(racing)).length, 1); assert.equal((await gateway(racing).get()).data()!.sanad.owner, 'sanad');
    // Written after the list was queued: it still leaves, and the chat stays with the colleague.
    await f.db.doc(`sanad_gateway_sessions/${session}`).set({ mode: 'live' });
    await staffWrote(racing, { 'sanad.seq': 12 }); let left = 0;
    // The worker met a waiting message first, so the funnel says «a colleague» as well.
    await racing.ref.update({ 'state.owner': 'human', 'state.handoff': { reason: 'moderator', atMs: nowMs, inboundId: null, resumeStage: 'active' } });
    const dispatch: DispatchDeps = { db: f.db, env, now: () => nowMs + 60_000, sleep: async () => {}, runtimeFresh: async () => ({ ...runtime, dryRun: false }),
      claimSlot: async () => ({ allowed: true, reason: 'ok' }), recordSuccess: async () => {}, recordFailure: async () => {}, mirror: async () => {},
      send: async (_session, _address, _text, beforeSend) => { assert(await beforeSend()); left++; return `synthetic-held-${left}`; } };
    assert.equal((await dispatchSanadOutbox(dispatch, { gatewayConversationId: racing.gatewayId })).sent, 1); assert.equal(left, 1);
    assert.equal((await gateway(racing).get()).data()!.sanad.owner, 'human');
    // A STOP in that same minute does cancel it.
    await gateway(synced).update({ 'sanad.stopInboundAtMs': nowMs + 1000 });
    assert.equal((await dispatchSanadOutbox(dispatch, { gatewayConversationId: synced.gatewayId })).cancelled, 1); assert.equal(left, 1);
    // Money stays with the person, the owner hears about it once, and the jobs are not lost to the customer.
    assert.equal(f.alerts.length, 0);
    const money = await f.customer('gateway', 'live'), job = await money.item('kit');
    await staffWrote(money, { 'sanad.reason': 'handoff', 'sanad.detail': 'payment', 'sanad.handoff': { reason: 'payment', priority: 'high', atMs: nowMs - 1000, status: 'routed' } });
    await f.run(); await f.run();
    assert.deepEqual([(await money.digest()).status, (await money.digest()).reason], ['skipped', 'gateway_control']); assert.equal((await outbox(money)).length, 0);
    assert.equal(f.alerts.length, 1); assert.match(f.alerts[0].text, /رجّع لسند/u); assert.equal((await gateway(money).get()).data()!.sanad.owner, 'human');
    const released = (await f.db.doc(`sanad_allocations/${job.allocId}`).get()).data() as Allocation;
    assert.deepEqual([released.state, released.releaseReason, finallyReleased(released)], ['released', 'digest_excluded', false]);
    // Sanad was reading «مش عايز أعيش» as the colleague wrote: the reason on the chat says a colleague, the hand-off says a crisis.
    const crisis = await f.customer('gateway', 'live'); await crisis.item('kit');
    await staffWrote(crisis, { 'sanad.handoff': { reason: 'distress', priority: 'high', atMs: nowMs - 31 * 60_000, status: 'pending' } });
    await f.run(); assert.equal((await outbox(crisis)).length, 0); assert.equal((await gateway(crisis).get()).data()!.sanad.owner, 'human'); assert.equal(f.alerts.length, 2);
    // Every job still waits for its translation: the day's list stays open, and goes out once there is one.
    const waiting = await f.customer('gateway', 'live'); await waiting.item('email', 'needs_translation'); await staffWrote(waiting);
    await f.run(); assert.deepEqual([(await waiting.digest()).status, (await waiting.digest()).reason], ['skipped', 'awaiting_translation']); assert.equal((await outbox(waiting)).length, 0);
    assert.equal((await gateway(waiting).get()).data()!.sanad.owner, 'human', 'nothing goes out, so the colleague keeps the chat');
    for (const key of f.statuses.keys()) if (f.statuses.get(key) === 'needs_translation') f.statuses.set(key, 'ready');
    await f.run({ nowMs: nowMs + 5 * 60_000 }); assert.equal((await waiting.digest()).status, 'built'); assert.equal((await outbox(waiting)).filter(d => d.digestId).length, 1);
    f.alerts.length = 1;
    // A customer who stopped is not a colleague's hold: skipped without an alert, as before.
    const stopped = await f.customer('gateway', 'live'); await stopped.item('kit'); await staffWrote(stopped, { 'sanad.stopInboundAtMs': nowMs - 1000 });
    await f.run(); assert.equal((await stopped.digest()).status, 'skipped'); assert.equal(f.alerts.length, 1);
    // The chat is busy with another turn: the next run sends it, nothing is skipped meanwhile.
    const busy = await f.customer('gateway', 'live'); await busy.item('kit'); await staffWrote(busy);
    await busy.ref.update({ lease: { owner: 'another-turn', untilMs: Date.now() + 9e9 } });
    await f.run({ nowMs: cairoAt(ymd, '09:40') }); assert.deepEqual([(await busy.digest()).status, (await busy.digest()).turnCommittedAtMs, (await outbox(busy)).length], ['built', undefined, 0]);
    g = (await gateway(busy).get()).data()!; assert.equal(g.sanad.owner, 'human', 'given back when the turn could not run');
    await busy.ref.update({ lease: null }); await f.run({ nowMs: cairoAt(ymd, '09:45') }); assert.equal((await outbox(busy)).length, 1);
  });
  await scenario('early delivery ack joins the digest at the fake dispatch commit', async f => {
    const c = await f.customer('gateway', 'live'); await c.item(); await f.run();
    const providerMessageId = 'synthetic-early-id', atMs = nowMs + 60_000;
    const dispatch: DispatchDeps = { db: f.db, env, now: () => atMs, sleep: async () => {}, runtimeFresh: async () => ({ ...runtime, dryRun: false }),
      claimSlot: async () => ({ allowed: true, reason: 'ok' }), recordSuccess: async () => {}, recordFailure: async () => {}, mirror: async () => {},
      send: async (_session, _address, _text, beforeSend) => {
        assert(await beforeSend()); markSessionInflight(session, atMs);
        await recordSanadAck({ db: f.db, env, now: () => atMs }, { session, providerMessageId, level: 3, atMs }); return providerMessageId;
      } };
    assert.equal((await dispatchSanadOutbox(dispatch, { gatewayConversationId: c.gatewayId })).sent, 1);
    assert.equal((await c.digest()).deliveredAtMs, atMs);
    assert.equal((await c.digest()).messageRef, gatewayMessageRef(session, providerMessageId, env));
  });
  for (const blockedCount of [3, 5]) await scenario(`${blockedCount} gate blocks advance across ticks within a 30-second budget`, async f => {
    const c = await f.customer(), master = validationMaster();
    const subjectId = (await c.ref.get()).data()!.subjectId;
    await f.db.doc(`sanad_cv_masters/${c.convId}`).set({ subjectId, current: master, status: 'approved',
      approval: { version: master.version, hash: master.hash, atMs: nowMs, inboundId: 'approval' } });
    for (let n = 0; n < 5; n++) {
      const a = await c.item();
      await f.db.doc(`sanad_postings/${a.sourcePostingId}`).set(JOB_POST_FIXTURES[3]);
    }
    let renders = 0, gateCalls = 0;
    const realNow = Date.now; let clockMs = realNow();
    f.deps.prepare = prepareApplication;
    f.deps.buildBrief = async () => ({ ...validationBrief(3), requestedFields: [] });
    f.deps.render = async () => { renders++; clockMs += 11_000;
      return { pdf: Buffer.from(tinyPdf()), pages: 1, squeezed: false, overPageLimit: false }; };
    f.deps.gate = async () => {
      const ok = ++gateCalls > blockedCount;
      return { ok, pages: 1, problems: ok ? [] : ['pdfjs:clipped', 'engine_disagreement'], missing: [], extra: [],
        minFontPt: 10, warnings: [], disagreement: !ok,
        engines: { pdfjs: { ok, pages: 1, problems: ok ? [] : ['clipped'], missing: [], extra: [], minFontPt: 10, warnings: [] },
          poppler: { ok: true, pages: 1, problems: [], missing: [], extra: [], engine: 'poppler', version: 'fixture' } } };
    };
    Date.now = () => clockMs;
    try {
      assert.equal((await f.run({ budgetMs: 30_000 })).status, 'partial');
      assert.equal(renders, 3); assert(!(await c.digestRef.get()).exists);
      const second = await f.run({ budgetMs: 30_000, nowMs: nowMs + 5 * 60_000 });
      assert.equal(second.status, 'complete'); assert.equal(second.built, 1);
      assert.equal(renders, 5, 'the next tick renders only the two remaining allocations');
      assert.equal(gateCalls, 5);
    } finally { Date.now = realNow; }
    const digest = await c.digest();
    assert.equal(digest.items.length, 5 - blockedCount);
    if (blockedCount === 5) { assert.equal(digest.status, 'skipped'); assert.equal(digest.reason, 'no_ready_items'); }
    else { assert.equal(digest.status, 'built'); assert(digest.deliveredAtMs); }
    await f.run(); assert.equal(renders, 5, 'completed days never restart gate preparation');
  });
  await scenario('missing digest after configured time plus 60 minutes alerts once despite a busy build lease', async f => {
    f.deps.runtime = { ...runtime, dryRun: false };
    await f.db.doc('sanad_config/daily').update({ digestAtLocal: '10:30' });
    const c = await f.customer('gateway', 'test'); await c.item();
    await f.db.doc(`sanad_digest_builds/${c.digestRef.id}`).set({ token: 'busy', untilMs: cairoAt(ymd, '13:00') });
    await f.run({ nowMs: cairoAt(ymd, '11:29') }); assert.equal(f.alerts.length, 0);
    await f.run({ nowMs: cairoAt(ymd, '11:30') });
    assert(!(await c.digestRef.get()).exists); assert.equal(f.alerts.length, 1);
    assert(f.alerts[0].text.includes('قايمة النهارده ماطلعتش')); assert(f.alerts[0].text.includes('🧪'));
    const claim = f.db.doc(`sanad_alerts/daily_stalled_${c.convId}_${ymd}`);
    assert.equal((await claim.get()).data()?.reason, 'digest_missing');
    await f.run({ nowMs: cairoAt(ymd, '11:35') }); assert.equal(f.alerts.length, 1);
    assert.equal((await f.db.collection('sanad_alerts').get()).size, 1);
  });
  await scenario('a digest document, including an unfinished build, suppresses the missing-digest alert', async f => {
    f.deps.runtime = { ...runtime, dryRun: false };
    const c = await f.customer('gateway', 'live'); await c.item();
    await c.ref.update({ lease: { owner: 'busy', untilMs: nowMs + 600_000 } });
    await f.run(); assert((await c.digestRef.get()).exists);
    await f.run({ nowMs: nowMs + 5 * 60_000 }); assert.equal(f.alerts.length, 0);
  });
  await scenario('missing-digest watchdog reuses allocation pages while allocation is pending', async f => {
    f.deps.runtime = { ...runtime, dryRun: false };
    const c = await f.customer('gateway', 'live'); await c.item();
    await f.db.doc(`sanad_alloc_runs/${ymd}`).set({ state: 'partial' });
    assert.equal((await f.run()).status, 'allocation_pending'); assert.equal(f.prepared.length, 0);
    assert.equal((await f.db.doc(`sanad_alerts/daily_stalled_${c.convId}_${ymd}`).get()).data()?.reason, 'digest_missing');
    assert.equal(f.alerts.length, 2, 'one run alert and one subscriber alert');
    await f.run(); assert.equal(f.alerts.length, 2);
  });
  for (const guard of ['released', 'test_excluded', 'customer_killed', 'holiday', 'friday', 'sim', 'dryRun', 'killed', 'daily_disabled', 'runtime_disabled'] as const)
    await scenario(`${guard} suppresses missing-digest watchdog alerts`, async f => {
      f.deps.runtime = { enabled: guard !== 'runtime_disabled', killed: guard === 'killed', dryRun: guard === 'dryRun' };
      const c = await f.customer(guard === 'sim' ? 'sim' : 'gateway', 'test'); const a = await c.item();
      if (guard === 'released') await f.db.doc(`sanad_allocations/${a.allocId}`).update({ state: 'released' });
      if (guard === 'test_excluded') await f.db.doc('sanad_config/daily').update({ testScope: false });
      if (guard === 'daily_disabled') await f.db.doc('sanad_config/daily').update({ enabled: false });
      if (guard === 'customer_killed') await f.db.doc(`sanad_customer_kills/${c.convId}`).set({ killed: true });
      await f.db.doc(`sanad_digest_builds/${c.digestRef.id}`).set({ token: 'busy', untilMs: nowMs + 600_000 });
      await f.run({ ...(guard === 'holiday' ? { holidays: new Set([ymd]) } : {}),
        ...(guard === 'friday' ? { nowMs: cairoAt('2026-11-27', '10:00') } : {}) });
      assert.equal(f.alerts.length, 0); assert.equal((await f.db.collection('sanad_alerts').get()).size, 0);
    });
  await scenario('purge removes private digest mapping for the erased subject', async f => {
    const c = await f.customer(); await c.item(); await f.run(); await c.send('امسح بياناتي');
    await purgeConversation({ db: f.db, blobStore: f.blobStore }, c.convId, 'erasure', nowMs + 120_000);
    assert(!(await c.digestRef.get()).exists);
  });
  // (د) DECISIONS #85: a translation-stalled customer gets exactly one delay message, not silence;
  // the stalled allocation stays reserved and a second run never duplicates the message.
  await scenario('translation-stalled digest sends the customer exactly one delay message', async f => {
    const c = await f.customer('gateway', 'live');
    const a = await c.item('kit', 'needs_translation');
    await f.run();
    const digest = await c.digest();
    assert.equal(digest.status, 'skipped'); assert.equal(digest.reason, 'awaiting_translation');
    const delayEntries = async () => (await f.db.collection('sanad_outbox').where('convId', '==', c.convId).get()).docs
      .map(d => d.data()).filter(e => e.text === DIGEST_DELAYED_AR);
    const first = await delayEntries();
    assert.equal(first.length, 1, 'exactly one delay message is queued for the customer');
    assert.equal(first[0].kind, 'proactive');
    assert((await f.db.doc(`sanad_digest_delay_notices/${digestIdFor(c.convId, ymd)}`).get()).exists, 'the once-a-day notice claim exists');
    const alloc = (await f.db.doc(`sanad_allocations/${a.allocId}`).get()).data() as Allocation;
    assert.equal(alloc.state, 'reserved', 'the stalled allocation is not released by the digest run');
    await f.run({ nowMs: nowMs + 5 * 60_000 });
    assert.equal((await delayEntries()).length, 1, 'a second run never duplicates the delay message');
  });
  await scenario('translation-stalled sim customer hears the delay message once in the transcript', async f => {
    const c = await f.customer('sim', 'test');
    await c.item('email', 'needs_translation');
    await f.run();
    const hits = (await readTranscript(f.db, c.convId)).filter(line => line.text === DIGEST_DELAYED_AR);
    assert.equal(hits.length, 1, 'the sim transcript carries the delay message exactly once');
    await f.run({ nowMs: nowMs + 5 * 60_000 });
    assert.equal((await readTranscript(f.db, c.convId)).filter(line => line.text === DIGEST_DELAYED_AR).length, 1);
  });
}
main().catch(error => { console.error('Daily digest emulator suite failed', error); process.exitCode = 1; });
