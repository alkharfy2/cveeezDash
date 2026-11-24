import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { cairoAt, DEFAULT_ALLOC_CONFIG } from '../sanad/alloc/config';
import { reserveAllocation, deliverKit, releaseAllocation } from '../sanad/alloc/ledger';
import { customerDayKey, scopedKey } from '../sanad/alloc/keys';
import type { Allocation } from '../sanad/alloc/types';
import { applicationContentHash, type TailoredRecord } from '../sanad/cv/application';
import { readSanadRuntimeFresh } from '../sanad/config';
import { DEFAULT_DAILY_CONFIG } from '../sanad/daily/config';
import { runSendQueue, sendGapMs, type SendQueueDeps, type SendState } from '../sanad/daily/send';
import { dryMailSender, mailHash, type SanadMailMessage, type SanadMailSender, type SanadSendOutcome } from '../sanad/daily/sender';
import { digestIdFor, digestItem, replyToDigest } from '../sanad/daily/store';
import type { Digest } from '../sanad/daily/types';
import { ensureConversation } from '../sanad/funnel/store';
import { initialFunnelState } from '../sanad/funnel/engine';
import { emptySubscription } from '../sanad/plans/subscription';
import type { Subscription } from '../sanad/plans/types';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { storeFile } from '../sanad/storage/files';
import type { MxDeps } from '../sanad/jobs/verify';

import { runSummaries } from '../sanad/daily/summary';
import { summaryIdFor } from '../sanad/daily/summary-store';
import type { Summary } from '../sanad/daily/types';
import { runFunnelTurn } from '../sanad/funnel/runner';
import { conversationIdFor, numberHashFor } from '../sanad/funnel/ids';
import { dispatchSanadOutbox, outboxCairoDay, type DispatchDeps } from '../sanad/gateway/dispatch';
import { recordSanadAck } from '../sanad/gateway/acks';
import { gatewayInboundId } from '../sanad/gateway/ids';
import { recordSummaryDelivery, applyKitDelivery, retryKitDeliveries } from '../sanad/daily/summary-delivery';
import { releaseSuppressedInbox } from '../sanad/daily/bounce';
import { replyToDaily } from '../sanad/daily/replies';
import { purgeConversation } from '../sanad/funnel/purge';
import * as copy from '../sanad/funnel/copy';

const DAY = 86_400_000, session = 'synthetic-summary-session';
const env = { NODE_ENV: 'test', SANAD_ENABLED: 'true', SANAD_ID_PEPPER: 'synthetic-summary-pepper-'.repeat(3), SANAD_GATEWAY_SESSIONS: session };
const runtime = { enabled: true, killed: false, dryRun: true };
async function fixture(db: Firestore, ymd = '2026-11-23') {
  const start = cairoAt(ymd, '10:00'), evening = cairoAt(ymd, '19:00');
  let serial = 0, nowMs = start;
  const id = () => `synthetic-${++serial}`;
  const blobStore = memoryBlobStore(), sent: { convId: string; message: SanadMailMessage }[] = [], prepared: string[] = [];
  let outcome: SanadSendOutcome = { result: 'sent', providerRef: 'fake-provider' };
  const sender: SanadMailSender = { kind: 'gmail', async send(convId, message) { sent.push({ convId, message }); return outcome; } };
  const mx: MxDeps & Required<Pick<MxDeps, 'resolveMx'>> = {
    resolveMx: async () => [{ exchange: 'fake-mx.example.test', priority: 10 }], now: () => new Date(nowMs), timeoutMs: 5,
  };
  const deps: SendQueueDeps = { db, env, blobStore, clock: () => nowMs,
    runtimeFresh: async () => ({ ...await readSanadRuntimeFresh(env, db), dryRun: false }),
    prepare: async (_deps, { allocId }) => {
      prepared.push(allocId);
      const a = (await db.doc(`sanad_allocations/${allocId}`).get()).data() as Allocation;
      return (await db.doc(`sanad_tailored/${a.applicationId}`).get()).data() as TailoredRecord;
    },
  };
  await db.doc('sanad_config/daily').set({ ...DEFAULT_DAILY_CONFIG, enabled: true, sendEnabled: true });
  await db.doc('sanad_config/alloc').set({ ...DEFAULT_ALLOC_CONFIG, enabled: true, perCustomerDayReservations: 10 });
  async function customer() {
    const chatKey = id(), numberKey = id(), convId = conversationIdFor('gateway', chatKey, env), gatewayId = id();
    const c = await ensureConversation(db, { convId, transport: 'gateway', numberHash: numberHashFor(numberKey, env), nowMs, synthetic: true,
      gateway: { conversationId: gatewayId, session } });
    await db.doc(`gateway_conversations/${gatewayId}`).set({ clientPhone: '+201001234567', sanad: {
      owner: 'sanad', seq: 1, reason: 'moderator_transfer', decidedBy: 'staff', sinceMs: nowMs - 1000, protected: true } });
    await db.doc(`gateway_sessions/${session}`).set({ status: 'WORKING' });
    await db.doc(`sanad_gateway_sessions/${session}`).set({ mode: 'transfer_only' });
    const sub: Subscription = { ...emptySubscription({ convId, transport: 'gateway', gatewayConversationId: gatewayId, session, sim: null, test: false }, nowMs),
      status: 'active', track: 'engineering', startedAtMs: nowMs - DAY, endsAtMs: nowMs + 100 * DAY,
      periods: [{ activationId: id(), planId: null, priceEgp: null, startMs: nowMs - DAY, endMs: nowMs + 100 * DAY,
        kind: 'new', by: 'test', guarantee: { type: 'email_sends', target: 30, count: 0, approvedSends: 0, interviewReported: false } }] };
    await db.doc(`sanad_subscriptions/${convId}`).set(sub);
    await db.doc(`sanad_conversations/${convId}`).update({ state: { ...initialFunnelState({ nowMs, synthetic: true }),
      owner: 'sanad', stage: 'active', profileConfirmedAtMs: nowMs,
      consent: { version: 'test', atMs: nowMs, inboundId: id(), reply: '1' }, paid: { activationId: id(), by: 'staff', atMs: nowMs },
      master: { status: 'approved', hash: 'synthetic-master', version: 1, failures: 0, editRounds: 0 },
      profile: { track: 'engineering', roleIds: ['eng_civil'], years: 4, cityText: 'القاهرة', governorate: 'cairo', metro: 'greater_cairo',
        gender: 'male', militaryStatus: 'completed', nationality: 'EG', certificates: [], skills: ['autocad'],
        currentEmployer: null, summaryAr: 'عميل تجريبي', facts: [] },
      applyConsent: { decision: 'granted', version: 'test', atMs: nowMs, inboundId: id(), reply: '1' },
    } });
    return { convId, subjectId: c.subjectId, chatKey, numberKey, gatewayId,
      ref: db.doc(`sanad_conversations/${convId}`), summaryRef: db.doc(`sanad_summaries/${summaryIdFor(convId, ymd)}`),
      gateway: { gatewayConversationId: gatewayId, session, workId: null, messageDocId: null, storedFileId: null } };
  }
  async function offer(existing?: Awaited<ReturnType<typeof customer>>, approved = true, channel: 'email' | 'kit' = 'email') {
    const c = existing ?? await customer();
    const vacancyId = id(), sourcePostingId = id(), employerId = id();
    const member = channel === 'email' ? { disposition: 'email_auto', channel: 'email' } : { disposition: 'kit', channel: 'site' };
    await db.doc(`sanad_employers/${employerId}`).set({ provisional: false });
    await db.doc(`sanad_vacancies/${vacancyId}`).set({ employerId, roleId: 'eng_civil', track: 'engineering', eligible: true,
      earliestMs: nowMs, governorate: 'cairo', metro: 'greater_cairo', seniority: 'mid_3_5', skills: ['autocad'],
      employerNameKeys: ['synthetic employer'], requirements: { version: 'req-v1', source: 'code', gender: null, militaryRequired: false,
        nationalities: null, minYears: 1, maxYears: 5, certificates: [], preferredCertificates: [], residency: null, other: [], conflicts: [] },
      eligibleEmail: channel === 'email', eligibleKit: channel === 'kit', ambiguousIdentity: false, confidential: false, members: { [sourcePostingId]: member } });
    await db.doc(`sanad_postings/${sourcePostingId}`).set({ ...member, vacancyId, applyEmail: `hr@${employerId}.test`,
      applyUrl: 'https://example.test/apply', updatedAtMs: nowMs, title: 'Synthetic role', employerName: 'Synthetic employer', city: 'Cairo' });
    const r = await reserveAllocation(db, { ...c, vacancyId, sourcePostingId, channel, score: 90, tieBreak: c.convId,
      policyVersion: 'test', runId: 'test', nowMs });
    assert(r.status === 'reserved');
    const a = (await db.doc(`sanad_allocations/${r.allocId}`).get()).data() as Allocation;
    const pdf = new TextEncoder().encode(`%PDF-synthetic-${a.applicationId}`);
    const file = await storeFile({ db, store: blobStore }, { kind: 'pdf', subjectKey: c.subjectId, bytes: pdf, contentType: 'application/pdf' });
    assert(file.fileId && !file.error);
    const record: TailoredRecord = { applicationId: a.applicationId, allocId: a.allocId, allocVersion: a.version, convId: c.convId, subjectId: c.subjectId,
      scope: 'live', channel, postingId: sourcePostingId, vacancyId, status: 'ready', contentHash: '', approval: null,
      masterVersion: 1, masterHash: 'synthetic-master', briefTextHash: 'synthetic-brief', selectionHash: 'synthetic-selection',
      validation: { validatorVersion: 'fake', ok: true, violations: [], atMs: nowMs }, coverage: { before: null, after: null },
      reasons: [], needsAnswer: [], reviewReasons: [], inputHash: 'synthetic-input', createdAtMs: nowMs, updatedAtMs: nowMs,
      email: { subject: { text: 'Synthetic exact subject', segments: [] }, body: { text: 'Synthetic exact body', segments: [] }, words: 3 }, kit: channel === 'kit' ? { cover: { text: 'Synthetic cover', segments: [] }, applyUrl: 'https://example.test/apply' } : null,
      cv: { fileId: file.fileId, sha256: mailHash(pdf), pages: 1, lang: 'en', gate: { ok: true } as NonNullable<TailoredRecord['cv']>['gate'] },
    };
    record.contentHash = applicationContentHash(record);
    await db.doc(`sanad_tailored/${a.applicationId}`).set(record);
    const digestRef = db.doc(`sanad_digests/${digestIdFor(c.convId, ymd)}`);
    const prior = (await digestRef.get()).data() as Digest | undefined;
    const items = [...(prior?.items ?? []), digestItem(a, { title: 'Synthetic role' }, (prior?.items.length ?? 0) + 1, false, record.contentHash)];
    await digestRef.set({ convId: c.convId, ymd, subjectId: c.subjectId, createdAtMs: start - 1000,
      turnCommittedAtMs: start - 500, status: 'built', items });
    if (approved) {
      const reply = await replyToDigest(db, c.convId, { kind: 'numbers', numbers: [items.length] }, { nowMs, inboundAtMs: nowMs });
      assert(reply.kind === 'result'); assert.deepEqual(reply.approved, [items.length]);
    }
    return { ...c, a, record, digestRef, pdf };
  }
  return { db, deps, blobStore, sender, mx, sent, prepared, customer, offer, ymd, start, evening,
    summaries: (atMs = evening, options: Partial<Parameters<typeof runSummaries>[1]> = {}) => runSummaries({ ...deps, runtime }, { nowMs: atMs, ...options }),
    summary: async (convId: string) => (await db.doc(`sanad_summaries/${summaryIdFor(convId, ymd)}`).get()).data() as Summary,
    send: (c: Awaited<ReturnType<typeof customer>>, text: string, atMs = evening + 60_000, inboundId = id()) => runFunnelTurn({ db, blobStore, env, runtime, nowMs: atMs }, {
      transport: 'gateway', chatKey: c.chatKey, numberKey: c.numberKey, gateway: c.gateway,
      input: { kind: 'inbound', adLead: false, message: { id: inboundId, atMs, kind: 'text', text, file: null } } }),
    dispatch: (atMs = evening + 60_000) => ({ db, env, now: () => atMs, sleep: async () => {}, runtimeFresh: async () => runtime,
      claimSlot: async () => { throw new Error('dry dispatch must not claim'); }, recordSuccess: async () => {}, recordFailure: async () => {}, mirror: async () => {},
      send: async () => { throw new Error('dry dispatch must not send'); } } as DispatchDeps),
    setOutcome: (value: SanadSendOutcome) => { outcome = value; },
    run: (atMs = nowMs, options: Partial<Parameters<typeof runSendQueue>[1]> = {}) => {
      nowMs = atMs; return runSendQueue(deps, { nowMs, sender, mx, ...options });
    },
    allocation: async (allocId: string) => (await db.doc(`sanad_allocations/${allocId}`).get()).data() as Allocation,
    sendState: async (convId: string) => (await db.doc(`sanad_send_state/${convId}`).get()).data() as SendState,
  };
}

async function scenario(label: string, test: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>, ymd?: string) {
  const projectId = `demo-summary-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId);
  try { await test(await fixture(getFirestore(app), ymd)); console.log(`✓ ${label}`); }
  finally { await deleteApp(app); }
}
async function ackEntry(f: Awaited<ReturnType<typeof fixture>>, entryId: string, atMs = f.evening + 30_000) {
  const providerMessageId = `synthetic-ack-${entryId}`;
  await f.db.doc(`sanad_outbox_acks/${gatewayInboundId(session, providerMessageId, env)}`).set({
    entryId, session, level: 0, levelAtMs: atMs - 1, history: [],
  });
  await recordSanadAck({ db: f.db, env }, { session, providerMessageId, level: 2, atMs });
  return providerMessageId;
}
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped daily summary emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  await scenario('off, time window, working days and budget keep summary inert', async f => {
    const c = await f.customer();
    await f.db.doc('sanad_config/daily').set({ enabled: false });
    let reads = 0;
    const db = new Proxy(f.db, { get(target, key) {
      if (key === 'doc') return (path: string) => { assert.equal(path, 'sanad_config/daily'); reads++; return target.doc(path); };
      throw new Error('Off summary touched another database operation');
    } });
    assert.equal((await runSummaries({ ...f.deps, db }, { nowMs: f.evening })).status, 'daily_disabled'); assert.equal(reads, 1);
    await f.db.doc('sanad_config/daily').set({ ...DEFAULT_DAILY_CONFIG, enabled: true });
    assert.equal((await f.summaries(cairoAt(f.ymd, '18:59'))).status, 'too_early');
    for (const time of ['21:00', '21:01']) assert.equal((await f.summaries(cairoAt(f.ymd, time))).status, 'too_late');
    assert.equal((await f.summaries(cairoAt('2026-11-27', '19:00'))).status, 'not_a_working_day');
    assert.equal((await f.summaries(f.evening, { holidays: new Set([f.ymd]) })).status, 'not_a_working_day');
    assert.equal((await f.summaries(f.evening, { budgetMs: 0 })).status, 'partial');
    assert(!(await c.summaryRef.get()).exists); assert.equal(f.prepared.length, 0);
  });
  await scenario('empty and ineligible customers have immutable skipped records and no messages', async f => {
    const empty = await f.customer();
    for (const reason of ['stopped', 'erased', 'not_opted_in', 'handoff'] as const) {
      const c = await f.customer();
      await c.ref.update(reason === 'stopped' ? { 'state.stoppedAtMs': f.start }
        : reason === 'erased' ? { 'state.erasureRequestedAtMs': f.start }
          : reason === 'not_opted_in' ? { 'state.paid': null } : { 'state.owner': 'human' });
      await f.summaries(); assert.equal((await f.summary(c.convId)).reason, reason);
    }
    assert.equal((await f.summary(empty.convId)).reason, 'nothing_to_say');
    assert.equal((await f.db.collection('sanad_outbox').get()).size, 0);
  });
  await scenario('concurrent builds publish once, stay immutable, close digest and resume a busy turn', async f => {
    const c = await f.customer(), email = await f.offer(c), kit = await f.offer(c, true, 'kit');
    await f.run(f.start); assert.equal((await f.allocation(email.a.allocId)).state, 'consumed');
    await c.ref.update({ lease: { owner: 'synthetic-busy', untilMs: f.evening + 300_000 } });
    await Promise.all([f.summaries(), f.summaries()]);
    const built = await f.summary(c.convId); assert.equal(built.sent.length, 1); assert.equal(built.kits.length, 1);
    assert.equal(built.turnCommittedAtMs, undefined);
    await c.ref.update({ lease: null }); await f.summaries(); await f.summaries();
    const content = JSON.stringify({ ...(await f.summary(c.convId)), turnCommittedAtMs: 0 });
    const before = await f.allocation(kit.a.allocId);
    for (const value of ['1', 'كله', 'لا']) {
      const reply = await f.send(c, value); assert(reply.status === 'ok');
      assert.deepEqual(reply.replies, [{ kind: 'text', text: copy.DIGEST_CLOSED }]);
    }
    assert.deepEqual(await f.allocation(kit.a.allocId), before);
    await f.db.doc(`sanad_postings/${email.a.sourcePostingId}`).update({ title: 'Changed title' });
    await f.summaries(); assert.equal(JSON.stringify({ ...(await f.summary(c.convId)), turnCommittedAtMs: 0 }), content);
    const outbox = await f.db.collection('sanad_outbox').where('summaryId', '==', c.summaryRef.id).get();
    assert.equal(outbox.size, 3); assert.equal(outbox.docs.filter(d => d.data().kitApplicationId === kit.a.applicationId).length, 1);
    assert(outbox.docs.every(d => d.data().turnKey === c.summaryRef.id && d.data().kind === 'proactive'));
  });
  await scenario('only ready kit with matching digest and approval hashes survives; hidden employer stays hidden', async f => {
    const c = await f.customer(), ready = await f.offer(c, true, 'kit'), changed = await f.offer(c, true, 'kit');
    const blocked = await f.offer(c, true, 'kit'), unapproved = await f.offer(c, false, 'kit');
    await f.db.doc(`sanad_vacancies/${ready.a.vacancyId}`).update({ confidential: true });
    await f.db.doc(`sanad_tailored/${changed.a.applicationId}`).update({ contentHash: 'changed' });
    await f.db.doc(`sanad_tailored/${blocked.a.applicationId}`).update({ status: 'needs_review' });
    await f.summaries(); const summary = await f.summary(c.convId);
    assert.deepEqual(summary.kits.map(k => k.applicationId), [ready.a.applicationId]);
    assert.equal(summary.kits[0].employerLabel, 'جهة سرية');
    const held = await f.allocation(changed.a.allocId); assert(held.needsReview); assert.equal(held.reviewReason, 'content_changed_after_approval');
    assert.equal((await f.allocation(blocked.a.allocId)).state, 'reserved'); assert.equal((await f.allocation(unapproved.a.allocId)).approvedAtMs, null);
    const raced = await f.customer(), k = await f.offer(raced, true, 'kit'), prepare = f.deps.prepare!;
    f.deps.prepare = async (...args) => { const record = await prepare(...args);
      await f.db.doc(`gateway_conversations/${raced.gatewayId}`).update({ 'sanad.stopInboundAtMs': f.start }); return record; };
    await f.summaries(); assert.equal((await f.summary(raced.convId)).reason, 'gateway_control');
    assert.equal((await f.db.collection('sanad_outbox').where('kitApplicationId', '==', k.a.applicationId).get()).size, 0);
  });
  await scenario('unanswered counts only digest email items released unapproved and extras remain extensible', async f => {
    const x = await f.offer(undefined, false);
    assert.equal((await releaseAllocation(f.db, x.a.allocId, { reason: 'unapproved', by: 'test', atMs: f.start + 1000 })).status, 'updated');
    await f.summaries(); assert.equal((await f.summary(x.convId)).unanswered, 1);
    const c = await f.customer();
    await runSummaries({ ...f.deps, runtime, extras: async () => ['معلومة إضافية'] }, { nowMs: f.evening });
    assert.deepEqual((await f.summary(c.convId)).extras, ['معلومة إضافية']);
  });
  await scenario('early ack joins summary and kit document at dispatch commit without nested ledger transactions', async f => {
    const x = await f.offer(undefined, true, 'kit'); await f.summaries();
    let serial = 0;
    const fakeSend = async (_session: string, _address: string, _payload: unknown, beforeSend: () => Promise<boolean>) => {
      assert(await beforeSend());
      const providerMessageId = `synthetic-early-summary-${++serial}`;
      await recordSanadAck({ db: f.db, env, now: () => f.evening + 60_000 }, { session, providerMessageId, level: 3, atMs: f.evening + 60_000 });
      return providerMessageId;
    };
    const deps: DispatchDeps = { ...f.dispatch(), blobStore: f.blobStore, runtimeFresh: async () => ({ ...runtime, dryRun: false }),
      claimSlot: async () => ({ allowed: true, reason: 'ok' }), send: fakeSend, sendFile: fakeSend };
    assert.equal((await dispatchSanadOutbox(deps, { gatewayConversationId: x.gatewayId })).sent, 3);
    assert.equal((await f.summary(x.convId)).deliveredAtMs, f.evening + 60_000);
    const kit = await f.allocation(x.a.allocId); assert.equal(kit.state, 'delivered');
    assert.equal(kit.history.filter(h => h.by === 'kit_delivery').length, 1);
  });
  await scenario('weekly counts delivered kits and sent emails, keeping their own immutable numbering', async f => {
    const c = await f.customer(), email = await f.offer(c), kit = await f.offer(c, true, 'kit');
    await f.run(f.start);
    assert.equal((await deliverKit(f.db, kit.a.applicationId, { deliveryRef: 'synthetic-earlier-kit', atMs: f.start + 1000 })).status, 'updated');
    await f.summaries(); const summary = await f.summary(c.convId);
    assert.equal(summary.weekly?.emailsSent, 1); assert.equal(summary.weekly?.kitsDelivered, 1);
    assert.deepEqual(new Set(summary.weekly?.asked.map(i => i.allocId)), new Set([email.a.allocId, kit.a.allocId]));
    assert.equal(summary.kits.length, 0);
  }, '2026-11-26');
  await scenario('digest plus summary and three kits take two slots; third proactive turn is capped, including production dry', async f => {
    const c = await f.customer(); for (let n = 0; n < 3; n++) await f.offer(c, true, 'kit');
    await f.summaries();
    const entries = await f.db.collection('sanad_outbox').where('summaryId', '==', c.summaryRef.id).get();
    const { summaryId: _summaryId, kitApplicationId: _kit, document: _document, ...base } = entries.docs.find(d => d.data().index === 0)!.data();
    const digestId = digestIdFor(c.convId, f.ymd);
    await f.db.doc('sanad_outbox/synthetic-digest').set({ ...base, digestId, turnKey: digestId, createdAtMs: f.start });
    await f.db.doc('sanad_outbox/synthetic-third').set({ ...base, turnKey: 'third', createdAtMs: f.evening + 30_000 });
    let calls = 0;
    const deps = { ...f.dispatch(), env: { ...env, NODE_ENV: 'production' }, runtimeFresh: async () => ({ ...runtime, dryRun: false }),
      send: async () => { calls++; throw new Error('production summary sent'); } };
    const result = await dispatchSanadOutbox(deps, { gatewayConversationId: c.gatewayId });
    assert.equal(result.dryRun, 8); assert.equal(calls, 0);
    assert.equal((await f.db.doc('sanad_outbox/synthetic-third').get()).data()?.reason, 'customer_daily_cap');
    assert.equal((await f.db.doc(`sanad_outbox_daily/${c.convId}_${outboxCairoDay(f.evening)}`).get()).data()?.count, 2);
    for (const entry of entries.docs) assert.equal((await entry.ref.get()).data()?.status, 'dry_run');
  });
  await scenario('kit ack consumes once, duplicate acks are harmless, pending ack survives crash before/after ledger', async f => {
    const c = await f.customer(), x = await f.offer(c, true, 'kit'); await f.summaries();
    const entry = (await f.db.collection('sanad_outbox').where('kitApplicationId', '==', x.a.applicationId).get()).docs[0];
    const providerMessageId = await ackEntry(f, entry.id);
    assert.equal((await f.summary(c.convId)).deliveredAtMs, f.evening + 30_000);
    const consumed = await f.allocation(x.a.allocId); assert.equal(consumed.state, 'delivered'); assert.equal(consumed.deliveryRef, entry.id);
    await Promise.all([2, 3, 2].map(level => recordSanadAck({ db: f.db, env }, { session, providerMessageId, level: level as 2 | 3, atMs: f.evening + 2000 })));
    assert.deepEqual(await f.allocation(x.a.allocId), consumed);
    const other = await f.customer(), pendingKit = await f.offer(other, true, 'kit'); await f.summaries();
    const pending = (await f.db.collection('sanad_outbox').where('kitApplicationId', '==', pendingKit.a.applicationId).get()).docs[0];
    // Commit just the durable ack half, then emulate a process death before calling the ledger.
    await f.db.runTransaction(async tx => { await recordSummaryDelivery(f.db, tx, pending.id, pending.data(), f.evening + 1000); });
    assert.equal((await f.allocation(pendingKit.a.allocId)).state, 'reserved');
    await assert.rejects(applyKitDelivery(f.db, pending.id, async () => { throw new Error('synthetic crash'); }));
    await retryKitDeliveries(f.db, { withinBudget: () => true }); assert.equal((await f.allocation(pendingKit.a.allocId)).state, 'delivered');
    // Death after the ledger commit but before clearing pending is also safe.
    await pending.ref.update({ kitDeliveryPending: true }); await f.summaries(cairoAt('2026-11-27', '10:00'));
    assert.equal((await pending.ref.get()).data()?.kitDeliveryPending, false);
    assert.equal((await f.allocation(pendingKit.a.allocId)).history.filter(h => h.by === 'kit_delivery').length, 1);
  });
  await scenario('bounce binds sole recent email, suppresses globally, releases other customers, queue refuses and reports deduplicate', async f => {
    const x = await f.offer(), other = await f.offer(); await f.run(f.start);
    // A second customer's queued allocation now points at the same inbox, as in a merged vacancy.
    await f.db.doc(`sanad_allocations/${other.a.allocId}`).update({ state: 'reserved', inboxKey: x.a.inboxKey, applyInbox: x.a.applyInbox, consumedAtMs: null });
    await f.db.doc(`sanad_postings/${other.a.sourcePostingId}`).update({ applyEmail: x.a.applyInbox });
    await f.summaries();
    const opts = { nowMs: f.evening + 60_000, inboundAtMs: f.evening + 60_000, inboundId: 'synthetic-repeat' };
    assert.equal(await replyToDaily(f.db, x.convId, 'الإيميل رجع', opts), copy.BOUNCE_CONFIRMED);
    assert.equal((await f.allocation(x.a.allocId)).state, 'consumed'); assert((await f.allocation(x.a.allocId)).bounce);
    assert.equal((await f.allocation(other.a.allocId)).releaseReason, 'vacancy_changed');
    const suppression = f.db.doc(`sanad_suppressed_inboxes/${x.a.inboxKey}`);
    assert.equal((await suppression.get()).data()?.reports, 1);
    await replyToDaily(f.db, x.convId, 'الإيميل رجع', opts); assert.equal((await suppression.get()).data()?.reports, 1);
    await replyToDaily(f.db, x.convId, 'الإيميل رجع', { ...opts, inboundId: 'synthetic-repeat-2' }); assert.equal((await suppression.get()).data()?.reports, 2);
    const newcomer = await f.customer();
    const blockedReserve = await reserveAllocation(f.db, { convId: newcomer.convId, vacancyId: x.a.vacancyId,
      sourcePostingId: x.a.sourcePostingId, channel: 'email', score: 90, tieBreak: 'synthetic', policyVersion: 'test', runId: 'test', nowMs: f.start });
    assert.equal(blockedReserve.status, 'refused');
    assert(blockedReserve.status === 'refused' && blockedReserve.reason === 'inbox_suppressed');
    assert.deepEqual(Object.keys((await suppression.get()).data()!).sort(), ['atMs', 'inboxKey', 'reason', 'releaseCursor', 'releasedAtMs', 'reports'].sort());
    // Requeue a synthetic reserved item to verify J-T2 still independently checks suppression.
    await f.db.doc(`sanad_allocations/${other.a.allocId}`).update({ state: 'reserved' });
    const before = f.sent.length; await f.run(f.start + 40 * 60_000); assert.equal(f.sent.length, before);
  });
  await scenario('bounce number requires delivered latest summary; ambiguous no-number clarifies then binds exactly that list', async f => {
    const c = await f.customer(), first = await f.offer(c), second = await f.offer(c);
    await f.run(f.start); await f.run(f.start + 30 * 60_000); await f.summaries();
    assert.equal(await replyToDaily(f.db, c.convId, 'الإيميل رجع 2', { nowMs: f.evening + 1000, inboundAtMs: f.evening + 1000, inboundId: 'before-ack' }), copy.BOUNCE_NOT_FOUND);
    const entry = (await f.db.collection('sanad_outbox').where('summaryId', '==', c.summaryRef.id).get()).docs[0]; await ackEntry(f, entry.id);
    const summary = await f.summary(c.convId); assert.equal(summary.sent.length, 2);
    const clarification = await f.send(c, 'الإيميل رجع'); assert(clarification.status === 'ok');
    assert(clarification.replies[0].kind === 'text' && clarification.replies[0].text.includes('أنهي إيميل'));
    const bound = summary.sent[1]; const reply = await f.send(c, '٢'); assert(reply.status === 'ok'); assert.deepEqual(reply.replies, [{ kind: 'text', text: copy.BOUNCE_CONFIRMED }]);
    assert((await f.allocation(bound.allocId)).bounce);
    const unbound = [first, second].find(x => x.a.allocId !== bound.allocId)!; assert.equal((await f.allocation(unbound.a.allocId)).bounce, undefined);
    const explicit = await f.send(c, 'رقم 1 رجع'); assert(explicit.status === 'ok'); assert.deepEqual(explicit.replies, [{ kind: 'text', text: copy.BOUNCE_CONFIRMED }]);
    const none = await f.customer(); const answer = await f.send(none, 'bounce'); assert(answer.status === 'ok'); assert.deepEqual(answer.replies, [{ kind: 'text', text: copy.BOUNCE_NOT_FOUND }]);
  });
  await scenario('suppression release is bounded at 200 and cron finishes the remaining reservations', async f => {
    const x = await f.offer();
    const batch = f.db.batch();
    for (let i = 0; i < 205; i++) { const allocId = `synthetic-clone-${i}`;
      batch.set(f.db.doc(`sanad_allocations/${allocId}`), { ...await f.allocation(x.a.allocId), allocId, applicationId: `${allocId}_v1` }); }
    batch.set(f.db.doc(`sanad_suppressed_inboxes/${x.a.inboxKey}`), { inboxKey: x.a.inboxKey, reason: 'customer_bounce', atMs: f.start, reports: 1, releasedAtMs: null, releaseCursor: null });
    await batch.commit();
    assert.equal(await releaseSuppressedInbox(f.db, x.a.inboxKey!, { nowMs: f.start, limit: 500 }), 200);
    const remaining = () => f.db.collection('sanad_allocations').where('inboxKey', '==', x.a.inboxKey).where('state', '==', 'reserved').get();
    assert.equal((await remaining()).size, 6); await f.summaries(f.start); assert.equal((await remaining()).size, 0);
  });
  for (const day of ['2026-11-26', '2026-11-25']) await scenario('last working day includes immutable weekly list and item-bound outcomes only after delivery', async f => {
    const c = await f.customer();
    const emails = []; for (let n = 0; n < 5; n++) emails.push(await f.offer(c));
    for (let n = 0; n < 5; n++) await f.run(f.start + n * 30 * 60_000);
    const holidays = day === '2026-11-25' ? new Set(['2026-11-26']) : new Set<string>();
    await f.summaries(f.evening, { holidays }); const summary = await f.summary(c.convId);
    assert.equal(summary.weekly?.emailsSent, 5); assert.equal(summary.weekly?.asked.length, 5);
    const before = await f.send(c, '2 5'); assert(before.status === 'ok'); assert.deepEqual(before.replies, [{ kind: 'text', text: copy.DIGEST_CLOSED }]);
    const entry = (await f.db.collection('sanad_outbox').where('summaryId', '==', c.summaryRef.id).get()).docs[0]; await ackEntry(f, entry.id);
    const reply = await f.send(c, '2 5'); assert(reply.status === 'ok'); assert.deepEqual(reply.replies, [{ kind: 'text', text: copy.OUTCOME_RECORDED }]);
    const repeat = await f.send(c, '2 5'); assert(repeat.status === 'ok'); assert.deepEqual(repeat.replies, [{ kind: 'text', text: copy.OUTCOME_ALREADY }]);
    for (const n of [2, 5]) assert((await f.allocation(summary.weekly!.asked[n - 1].allocId)).outcomes.called);
    const interview = await f.send(c, 'انترفيو 2'); assert(interview.status === 'ok'); assert((await f.allocation(summary.weekly!.asked[1].allocId)).outcomes.interview);
    for (const value of ['محدش', 'لا', 'لسه']) { const no = await f.send(c, value); assert(no.status === 'ok'); assert.deepEqual(no.replies, [{ kind: 'text', text: copy.OUTCOME_NONE }]); }
    const invalid = await f.send(c, '1 99'); assert(invalid.status === 'ok'); assert.deepEqual(invalid.replies, [{ kind: 'text', text: copy.OUTCOME_CLARIFY }]);
    const staleAt = f.evening + 8 * DAY;
    assert.equal(await replyToDaily(f.db, c.convId, 'انترفيو 2', { nowMs: staleAt, inboundAtMs: staleAt, inboundId: 'stale-weekly' }), copy.OUTCOME_CLARIFY);
    assert.deepEqual((await f.summary(c.convId)).weekly, summary.weekly);
  }, day);
  await scenario('purge removes summaries and bounce reports but keeps anonymous suppression', async f => {
    const x = await f.offer(); await f.run(f.start); await f.summaries();
    await f.send(x, 'bounce'); await f.send(x, 'امسح بياناتي', f.evening + 120_000);
    await purgeConversation({ db: f.db, blobStore: f.blobStore }, x.convId, 'erasure', f.evening + 180_000);
    assert(!(await x.summaryRef.get()).exists);
    assert.equal((await f.db.collection('sanad_bounce_reports').where('convId', '==', x.convId).get()).size, 0);
    assert((await f.db.doc(`sanad_suppressed_inboxes/${x.a.inboxKey}`).get()).exists);
  });
}
main().catch(() => { console.error('Daily summary emulator suite failed'); process.exitCode = 1; });
