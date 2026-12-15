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

const DAY = 86_400_000, session = 'synthetic-autopilot-session';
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
  await db.doc('sanad_config/daily').set({ ...DEFAULT_DAILY_CONFIG, enabled: true, sendEnabled: true, autopilotEnabled: true });
  await db.doc(`sanad_alloc_runs/${ymd}`).set({ state: 'complete' });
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
    await db.doc('sanad_oauth_tokens/' + convId).set({ status: 'connected', subjectId: c.subjectId });
    return { convId, subjectId: c.subjectId, chatKey, numberKey, gatewayId,
      ref: db.doc(`sanad_conversations/${convId}`), summaryRef: db.doc(`sanad_summaries/${summaryIdFor(convId, ymd)}`),
      gateway: { gatewayConversationId: gatewayId, session, workId: null, messageDocId: null, storedFileId: null } };
  }
  async function offer(existing?: Awaited<ReturnType<typeof customer>>, approved = true, channel: 'email' | 'kit' = 'email', makeDigest = true) {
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
    if (makeDigest) await digestRef.set({ convId: c.convId, ymd, subjectId: c.subjectId, createdAtMs: start - 1000,
      turnCommittedAtMs: start - 500, messageRef: 'synthetic-dispatched-digest', status: 'built', items });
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

import { runAutopilot } from '../sanad/daily/autopilot';
import { runDigests } from '../sanad/daily/digest';
import { autopilotExtras } from '../sanad/daily/autopilot-policy';
import type { Conversation } from '../sanad/funnel/store';
import { AUTOPILOT_CONSENT_VERSION } from '../sanad/funnel/types';

type Fixture = Awaited<ReturnType<typeof fixture>>;
type Customer = Awaited<ReturnType<Fixture['customer']>>;
async function scenario(label: string, test: (f: Fixture) => Promise<void>, ymd?: string) {
  const projectId = `demo-auto-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId);
  try { await test(await fixture(getFirestore(app), ymd)); console.log(`✓ ${label}`); }
  finally { await deleteApp(app); }
}
async function autoOn(f: Fixture, c: Customer, onAtMs = f.start - DAY) {
  await c.ref.update({ 'state.autopilot': { status: 'on', offeredAtMs: onAtMs - 1000, offerSummaryId: 'synthetic-prior-offer',
    onAtMs, offAtMs: null, consent: { kind: 'autopilot', version: AUTOPILOT_CONSENT_VERSION, atMs: onAtMs, inboundId: 'prior-consent', reply: '1' } } });
}
async function seedApprovals(f: Fixture, c: Customer, count = 5, mode = 'customer', subjectId = c.subjectId) {
  for (let n = 0; n < count; n++) {
    const applicationId = `historical-${c.convId}-${mode}-${subjectId}-${n}`;
    await f.db.doc(`sanad_allocations/${applicationId}`).set({ convId: c.convId, applicationId, vacancyId: `historical-vacancy-${n}`,
      approvalMode: mode, approvedAtMs: f.start - DAY, state: 'released', digestYmd: '2026-11-01' });
    await f.db.doc(`sanad_tailored/${applicationId}`).set({ convId: c.convId, subjectId });
  }
}
async function buildAuto(f: Fixture, c: Customer) {
  await autoOn(f, c);
  const item = await f.offer(c, false, 'email', false);
  await runDigests({ ...f.deps, runtime }, { nowMs: f.start });
  const digest = (await item.digestRef.get()).data() as Digest;
  assert.equal(digest.items.length, 1); assert.equal(digest.items[0].auto, true);
  return item;
}
async function delivered(f: Fixture, c: Customer, atMs = f.start + 1000) {
  const digestRef = f.db.doc(`sanad_digests/${digestIdFor(c.convId, f.ymd)}`);
  await digestRef.update({ deliveredAtMs: atMs });
  const d = (await digestRef.get()).data() as Digest;
  for (const i of d.items) await f.db.doc(`sanad_allocations/${i.allocId}`).update({ digestDeliveredAtMs: atMs });
  return atMs;
}
const runAuto = (f: Fixture, atMs: number, extra: Partial<Parameters<typeof runAutopilot>[0]> = {}) =>
  runAutopilot({ ...f.deps, runtime, ...extra }, { nowMs: atMs });
async function offeredSummary(f: Fixture, c: Customer) {
  await seedApprovals(f, c); await f.summaries();
  assert.deepEqual((await f.summary(c.convId)).offers, ['autopilot']);
  await c.summaryRef.update({ deliveredAtMs: f.evening + 1000 });
}
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped daily autopilot emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  await scenario('five distinct customer approvals, current subject, spacing and a committed offer only once', async f => {
    const c = await f.customer();
    await seedApprovals(f, c, 5, 'autopilot');
    await seedApprovals(f, c, 5, 'customer', 'revoked-subject');
    const extras = async () => autopilotExtras(f.db, c.convId, (await c.ref.get()).data() as Conversation,
      { enabled: true, weekly: false, nowMs: f.evening });
    assert.deepEqual((await extras()).offers, []);
    await seedApprovals(f, c, 4); assert.deepEqual((await extras()).offers, []);
    // A second allocation for the same vacancy isn't a fifth approval.
    await f.db.doc('sanad_allocations/duplicate-history').set({ convId: c.convId, applicationId: 'duplicate-history',
      vacancyId: 'historical-vacancy-0', approvalMode: 'customer', approvedAtMs: f.start });
    await f.db.doc('sanad_tailored/duplicate-history').set({ convId: c.convId, subjectId: c.subjectId });
    assert.deepEqual((await extras()).offers, []);
    await seedApprovals(f, c);
    await c.ref.update({ 'state.synthetic': false });
    assert.deepEqual(await extras(), { extras: [], offers: [] }, 'real subscribers receive no unsupported autopilot offer');
    await c.ref.update({ 'state.synthetic': true });
    await c.ref.update({ lease: { owner: 'busy-fixture', untilMs: f.evening + 60_000 } });
    await f.summaries(); assert.equal((await c.ref.get()).data()?.state.autopilot, null);
    await c.ref.update({ lease: null }); await f.summaries(); await f.summaries();
    assert.deepEqual((await f.summary(c.convId)).offers, ['autopilot']);
    const a = (await c.ref.get()).data()?.state.autopilot;
    assert.equal(a.offerSummaryId, c.summaryRef.id); assert(a.offeredAtMs >= f.evening);
    assert.deepEqual((await extras()).offers, []);
    await c.ref.update({ 'state.autopilot.offeredAtMs': f.evening - 14 * DAY + 1 });
    assert.deepEqual((await extras()).offers, []);
    await c.ref.update({ 'state.autopilot.offeredAtMs': f.evening - 14 * DAY });
    assert.deepEqual((await extras()).offers, ['autopilot']);
  });
  await scenario('never offer on the weekly day, even with five approvals', async f => {
    const c = await f.customer(); await seedApprovals(f, c); await f.summaries();
    const s = await f.summary(c.convId); assert(s.weekly); assert.deepEqual(s.offers, []);
    assert.equal((await c.ref.get()).data()?.state.autopilot, null);
  }, '2026-11-26');
  await scenario('delivered offer binds a bare yes and records the consent and event once', async f => {
    const c = await f.customer(); await offeredSummary(f, c);
    const r = await f.send(c, '١', f.evening + 2000, 'auto-yes'); assert(r.status === 'ok');
    const a = (await c.ref.get()).data()?.state.autopilot; assert.equal(a.status, 'on');
    assert.deepEqual(a.consent, { kind: 'autopilot', version: AUTOPILOT_CONSENT_VERSION, atMs: f.evening + 2000, inboundId: 'auto-yes', reply: '1' });
    await f.send(c, '١', f.evening + 2000, 'auto-yes');
    assert.equal((await f.db.collection('sanad_consents').where('kind', '==', 'autopilot').get()).size, 1);
    assert.equal((await f.db.collection('sanad_funnel_events').where('name', '==', 'autopilot_on').get()).size, 1);
    const nextMorning = cairoAt('2026-11-24', '10:00');
    await f.run(nextMorning); // Advance the fixture clock; no approved email is queued.
    await f.offer(c, false, 'email', false);
    await f.db.doc('sanad_alloc_runs/2026-11-24').set({ state: 'complete' });
    await runDigests({ ...f.deps, runtime }, { nowMs: nextMorning });
    const next = (await f.db.doc(`sanad_digests/${digestIdFor(c.convId, '2026-11-24')}`).get()).data() as Digest;
    assert.equal(next.items.length, 1); assert.equal(next.items[0].auto, true);
  });
  await scenario('only the offer text ack can establish delivery; only «1» binds to that delivery', async f => {
    for (const text of ['1', '١']) {
      const c = await f.customer(); await seedApprovals(f, c); await f.summaries();
      await f.db.runTransaction(tx => recordSummaryDelivery(f.db, tx, 'synthetic-unrelated-entry',
        { convId: c.convId, summaryId: c.summaryRef.id, index: 1 }, f.evening + 1000));
      assert.equal((await f.summary(c.convId)).deliveredAtMs, undefined);
      await f.db.runTransaction(tx => recordSummaryDelivery(f.db, tx, 'synthetic-offer-text',
        { convId: c.convId, summaryId: c.summaryRef.id, index: 0 }, f.evening + 2000));
      await f.send(c, text, f.evening + 3000); assert.equal((await c.ref.get()).data()?.state.autopilot.status, 'on');
    }
  });
  await scenario('no bare yes before delivery, another day, weekly binding or explicit start before an offer', async f => {
    const c = await f.customer();
    await f.send(c, 'شغّل التلقائي', f.start); assert.equal((await c.ref.get()).data()?.state.autopilot, null);
    await seedApprovals(f, c); await f.summaries();
    await f.send(c, '1', f.evening + 2000); assert.equal((await c.ref.get()).data()?.state.autopilot.status, 'off');
    await c.summaryRef.update({ deliveredAtMs: f.evening + 3000 });
    await f.send(c, '1', cairoAt('2026-11-24', '10:00')); assert.equal((await c.ref.get()).data()?.state.autopilot.status, 'off');
    await c.summaryRef.update({ weekly: { emailsSent: 0, kitsDelivered: 0, asked: [] } });
    await f.send(c, '1', f.evening + 4000); assert.equal((await c.ref.get()).data()?.state.autopilot.status, 'off');
    await c.summaryRef.update({ weekly: null });
    await f.send(c, 'شغل التلقائي', cairoAt('2026-11-24', '10:01')); assert.equal((await c.ref.get()).data()?.state.autopilot.status, 'on');
  });
  await scenario('digest marks only ready, high scoring, authority email items', async f => {
    const c = await f.customer(); await autoOn(f, c);
    const good = await f.offer(c, false, 'email', false);
    const approval = await f.offer(c, false, 'email', false), low = await f.offer(c, false, 'email', false);
    const review = await f.offer(c, false, 'email', false), confidential = await f.offer(c, false, 'email', false);
    const kit = await f.offer(c, false, 'kit', false);
    await f.db.doc(`sanad_allocations/${approval.a.allocId}`).update({ needsApproval: true });
    await f.db.doc(`sanad_allocations/${low.a.allocId}`).update({ score: 79 });
    await f.db.doc(`sanad_tailored/${review.a.applicationId}`).update({ status: 'needs_review', reviewReasons: ['first_three'] });
    await f.db.doc(`sanad_vacancies/${confidential.a.vacancyId}`).update({ confidential: true });
    await runDigests({ ...f.deps, runtime }, { nowMs: f.start });
    const digest = (await good.digestRef.get()).data() as Digest;
    assert.equal(digest.items.length, 6); assert.deepEqual(digest.items.filter(i => i.auto).map(i => i.applicationId), [good.a.applicationId]);
    assert(digest.items.some(i => i.applicationId === kit.a.applicationId && !i.auto));
  });
  await scenario('at delivered+1h59 no approval; +2h atomically binds content and queue dry sends', async f => {
    const c = await f.customer(), item = await buildAuto(f, c), ack = await delivered(f, c);
    assert.equal((await runAuto(f, ack + 119 * 60_000)).approved, 0);
    assert.equal((await runAuto(f, ack + 120 * 60_000)).approved, 1);
    const a = await f.allocation(item.a.allocId); assert.equal(a.approvalMode, 'autopilot');
    const r = (await f.db.doc(`sanad_tailored/${a.applicationId}`).get()).data()!;
    assert.equal(r.approval.by, 'autopilot'); assert.equal(r.approval.contentHash, r.contentHash);
    assert.equal((await runAuto(f, ack + 121 * 60_000)).approved, 0);
    assert.equal((await f.run(ack + 121 * 60_000, { sender: dryMailSender(f.db) })).dryRun, 1);
    assert.equal((await f.allocation(a.allocId)).state, 'reserved');
  });
  await scenario('content changed after marking goes to review without approval', async f => {
    const c = await f.customer(), item = await buildAuto(f, c), ack = await delivered(f, c);
    await f.db.doc(`sanad_tailored/${item.a.applicationId}`).update({ contentHash: 'synthetic-changed' });
    assert.equal((await runAuto(f, ack + 2 * 60 * 60_000)).approved, 0);
    const a = await f.allocation(item.a.allocId); assert.equal(a.needsReview, true);
    assert.equal(a.reviewReason, 'content_changed_after_approval'); assert.equal(a.approvedAtMs, null);
  });
  await scenario('fresh off, handoff, erasure, disabled flag and higher score policy between marking and approval', async f => {
    for (const block of ['off', 'handoff', 'erased', 'disabled', 'score'] as const) {
      await f.db.doc('sanad_config/daily').update({ autopilotEnabled: true });
      await f.db.doc('sanad_config/match').set({ autopilotMinScore: 80 });
      const c = await f.customer(), item = await buildAuto(f, c), ack = await delivered(f, c);
      if (block === 'off') await f.send(c, 'بطّل التلقائي', ack + 1000);
      if (block === 'handoff') await c.ref.update({ 'state.owner': 'human' });
      if (block === 'erased') await c.ref.update({ 'state.erasureRequestedAtMs': ack + 1000 });
      if (block === 'disabled') await f.db.doc('sanad_config/daily').update({ autopilotEnabled: false });
      if (block === 'score') await f.db.doc('sanad_config/match').set({ autopilotMinScore: 95 });
      assert.equal((await runAuto(f, ack + 120 * 60_000)).approved, 0);
      assert.equal((await f.allocation(item.a.allocId)).approvedAtMs, null);
    }
  });
  await scenario('off clears pending auto marks even if re-enabled before the digest is delivered', async f => {
    const c = await f.customer(), item = await buildAuto(f, c);
    await f.send(c, 'وقف التلقائي', f.start + 1000);
    // Re-enable using the prior delivered offer. Keep the off timestamp and the immutable marks.
    await c.ref.update({ 'state.autopilot.status': 'on', 'state.autopilot.onAtMs': f.start + 2000 });
    const ack = await delivered(f, c, f.start + 3000);
    await runAuto(f, ack + 120 * 60_000); assert.equal((await f.allocation(item.a.allocId)).approvedAtMs, null);
  });
  await scenario('number cancellation and bare no release all before approval', async f => {
    const c = await f.customer(); await autoOn(f, c);
    const first = await f.offer(c, false, 'email', false), second = await f.offer(c, false, 'email', false);
    await runDigests({ ...f.deps, runtime }, { nowMs: f.start }); const ack = await delivered(f, c);
    const d = (await first.digestRef.get()).data() as Digest, n = d.items.find(i => i.allocId === second.a.allocId)!.n;
    await f.send(c, `الغي ${n}`, ack + 60_000); assert.equal((await f.allocation(second.a.allocId)).releaseReason, 'declined');
    await f.send(c, 'لا', ack + 120_000); assert.equal((await f.allocation(first.a.allocId)).releaseReason, 'declined');
    assert.equal((await runAuto(f, ack + 2 * 60 * 60_000)).approved, 0);
  });
  await scenario('cancellation after the window before send and off release approved autopilot reservations', async f => {
    const c = await f.customer(), item = await buildAuto(f, c), ack = await delivered(f, c);
    await runAuto(f, ack + 2 * 60 * 60_000);
    await f.send(c, 'الغي 1', ack + 121 * 60_000); assert.equal((await f.allocation(item.a.allocId)).state, 'released');
    const other = await f.customer(), pending = await buildAuto(f, other), otherAck = await delivered(f, other);
    await runAuto(f, otherAck + 2 * 60 * 60_000);
    await f.send(other, 'وقّف التلقائي', otherAck + 121 * 60_000);
    assert.equal((await other.ref.get()).data()?.state.autopilot.status, 'off');
    assert.equal((await f.allocation(pending.a.allocId)).releaseReason, 'declined');
    assert.equal((await f.run(otherAck + 122 * 60_000, { sender: dryMailSender(f.db) })).dryRun, 0);
  });
  await scenario('customer off still works with both daily switches disabled', async f => {
    const c = await f.customer(), item = await buildAuto(f, c), ack = await delivered(f, c);
    await runAuto(f, ack + 120 * 60_000);
    await f.db.doc('sanad_config/daily').update({ enabled: false, autopilotEnabled: false });
    await f.send(c, 'وقّف التلقائي', ack + 121 * 60_000);
    assert.equal((await c.ref.get()).data()?.state.autopilot.status, 'off');
    assert.equal((await f.allocation(item.a.allocId)).releaseReason, 'declined');
  });
  await scenario('cancel has current subject and open digest fences and is honest about sent/in-flight items', async f => {
    const c = await f.customer(), item = await buildAuto(f, c), ack = await delivered(f, c);
    await f.db.doc(`sanad_allocations/${item.a.allocId}`).update({ state: 'consumed', consumedAtMs: ack + 1000 });
    let reply = await replyToDaily(f.db, c.convId, 'الغي 1', { nowMs: ack + 2000, inboundAtMs: ack + 2000, inboundId: 'cancel-sent' });
    assert.equal(reply, 'رقم 1 اتبعت بالفعل.');
    await f.db.doc(`sanad_allocations/${item.a.allocId}`).update({ state: 'authorised' });
    reply = await replyToDaily(f.db, c.convId, 'متبعتش 1', { nowMs: ack + 3000, inboundAtMs: ack + 3000, inboundId: 'cancel-in-flight' });
    assert.equal(typeof reply, 'string'); assert((reply as string).includes('بدأ إرساله'));
    await item.digestRef.update({ subjectId: 'revoked-subject' });
    assert.equal(await replyToDaily(f.db, c.convId, 'لا 1', { nowMs: ack + 4000, inboundAtMs: ack + 4000, inboundId: 'cancel-stale' }), copy.DIGEST_CLARIFY);
    await item.digestRef.update({ subjectId: c.subjectId });
    await c.summaryRef.set({ convId: c.convId, subjectId: c.subjectId, status: 'built', turnCommittedAtMs: ack + 5000 });
    assert.equal(await replyToDaily(f.db, c.convId, 'الغي 1', { nowMs: ack + 6000, inboundAtMs: ack + 6000, inboundId: 'cancel-closed' }), copy.DIGEST_CLOSED);
    assert.equal((await f.allocation(item.a.allocId)).state, 'authorised');
  });
  await scenario('no ack means no approval, two working days yield one alert', async f => {
    const c = await f.customer(), item = await buildAuto(f, c);
    const d = (await item.digestRef.get()).data() as Digest;
    await f.db.doc(`sanad_digests/${digestIdFor(c.convId, '2026-11-22')}`).set({ ...d, ymd: '2026-11-22' });
    assert.equal((await runAuto(f, cairoAt(f.ymd, '13:01'))).approved, 0);
    await runAuto(f, cairoAt(f.ymd, '13:02'));
    const alerts = await f.db.collection('sanad_alerts').get(); assert.equal(alerts.size, 1);
    assert.deepEqual(Object.keys(alerts.docs[0].data()).sort(), ['at', 'convId', 'kind', 'ymd']);
    assert.equal(alerts.docs[0].id, `daily_noack_${c.convId}_${f.ymd}`);
  });
  await scenario('late opt-in, STOP during preparation, unpaid and deadline all fail closed', async f => {
    for (const block of ['late', 'stop', 'unpaid', 'deadline', 'review'] as const) {
      const c = await f.customer(), item = await buildAuto(f, c), ack = await delivered(f, c);
      if (block === 'late') await autoOn(f, c, ack + 1000);
      if (block === 'unpaid') await f.db.doc(`sanad_subscriptions/${c.convId}`).update({ status: 'expired' });
      if (block === 'deadline') await f.db.doc(`sanad_allocations/${item.a.allocId}`).update({ approvalDeadlineMs: ack + 119 * 60_000 });
      if (block === 'review') await f.db.doc(`sanad_tailored/${item.a.applicationId}`).update({ status: 'needs_review' });
      const deps = block === 'stop' ? { prepare: async (...args: Parameters<NonNullable<typeof f.deps.prepare>>) => {
        const r = await f.deps.prepare!(...args); await c.ref.update({ 'state.stoppedAtMs': ack + 1000 }); return r;
      } } : {};
      await runAuto(f, ack + 120 * 60_000, deps); assert.equal((await f.allocation(item.a.allocId)).approvedAtMs, null);
    }
  });
  await scenario('disabled means no offer, no marks, no approval; skipped offer never changes state', async f => {
    await f.db.doc('sanad_config/daily').update({ autopilotEnabled: false });
    const c = await f.customer(); await autoOn(f, c); await f.offer(c, false, 'email', false);
    await runDigests({ ...f.deps, runtime }, { nowMs: f.start });
    const d = (await f.db.doc(`sanad_digests/${digestIdFor(c.convId, f.ymd)}`).get()).data() as Digest;
    assert(d.items.every(i => !i.auto)); assert.equal((await runAuto(f, f.start + 2 * 60 * 60_000)).status, 'autopilot_disabled');
    const manual = await f.customer(); await seedApprovals(f, manual); await f.summaries(); assert.deepEqual((await f.summary(manual.convId)).offers, []);
    await f.db.doc('sanad_config/daily').update({ autopilotEnabled: true });
    const stopped = await f.customer(); await seedApprovals(f, stopped); await stopped.ref.update({ 'state.stoppedAtMs': f.start });
    await f.summaries(); assert.equal((await f.summary(stopped.convId)).status, 'skipped');
    assert.equal((await stopped.ref.get()).data()?.state.autopilot, null);
  });
  await scenario('off tick is one read; weekends, holidays, killed runtime and zero budget stay inert', async f => {
    await f.db.doc('sanad_config/daily').update({ autopilotEnabled: false });
    let reads = 0;
    const db = new Proxy(f.db, { get(target, key) {
      if (key === 'doc') return (path: string) => { assert.equal(path, 'sanad_config/daily'); reads++; return target.doc(path); };
      throw new Error('Disabled autopilot touched another database operation');
    } });
    assert.equal((await runAutopilot({ ...f.deps, db }, { nowMs: f.start })).status, 'autopilot_disabled'); assert.equal(reads, 1);
    await f.db.doc('sanad_config/daily').update({ autopilotEnabled: true });
    assert.equal((await runAuto(f, cairoAt('2026-11-27', '10:00'))).status, 'outside_hours');
    assert.equal((await runAutopilot({ ...f.deps, runtime }, { nowMs: f.start, holidays: new Set([f.ymd]) })).status, 'outside_hours');
    assert.equal((await runAuto(f, f.start, { runtime: { enabled: false, killed: true, dryRun: true } })).status, 'disabled');
    assert.equal((await runAutopilot({ ...f.deps, runtime }, { nowMs: f.start, budgetMs: 0 })).status, 'partial');
    assert.equal((await f.db.collection('sanad_allocations').get()).size, 0);
  });
}
main().catch(error => { console.error(error); process.exitCode = 1; });
