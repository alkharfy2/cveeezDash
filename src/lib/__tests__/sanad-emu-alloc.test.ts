import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { DEFAULT_ALLOC_CONFIG, cairoAt, saveAllocConfig, readAllocConfig } from '../sanad/alloc/config';
import { ALLOC_COL, type Allocation, type EmployerLedger } from '../sanad/alloc/types';
import { appliedKey, customerDayKey, scopedKey, inboxKeyFor } from '../sanad/alloc/keys';
import { DAY_MS } from '../sanad/alloc/decisions';
import { mergeEmployerLedgers } from '../sanad/alloc/merge';
import { reserveAllocation, authoriseSend, completeSend, deliverKit, markApproved, markDigestDelivered,
  kitTransportBlock, recordOutcome, releaseAllocation, reportKitSubmission, resolveCanonicalEmployer, resolveReview, sweepAllocations,
  type ReserveResult } from '../sanad/alloc/ledger';
import { emptySubscription } from '../sanad/plans/subscription';
import type { Subscription } from '../sanad/plans/types';
import { initialFunnelState } from '../sanad/funnel/engine';
import { resolveEmployer, upsertPosting } from '../sanad/jobs/store';
import { normalizePosting } from '../sanad/jobs/normalize';
import { normalizeCompany } from '../sanad/jobs/fingerprint';

async function sweepBudgetScenario() {
  const projectId = `demo-alloc-budget-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId), db = getFirestore(app);
  const nowMs = cairoAt('2026-11-23', '10:00');
  try {
    // Expired authorisations only need their lease fields to be flagged for review.
    const refs = ['first', 'second'].map(id => db.doc(`${ALLOC_COL.allocations}/${id}`));
    for (const ref of refs) await ref.set({ allocId: ref.id, state: 'authorised', needsReview: false, authLeaseUntilMs: nowMs - 1 });
    let reads = 0;
    const partial = await sweepAllocations(db, { nowMs, budgetMs: 1000, limit: 500,
      // Start + four query checks + four page checks + the first transaction fit; the next check expires.
      elapsedNowMs: () => ++reads <= 10 ? 0 : 1001,
    });
    assert.equal(partial.budgetExhausted, true); assert.equal(partial.flaggedReview, 1);
    assert.deepEqual(partial.released, {});
    assert.equal((await refs[0].get()).data()?.needsReview, true);
    assert.equal((await refs[1].get()).data()?.needsReview, false);
    const finished = await sweepAllocations(db, { nowMs, budgetMs: 1000, limit: 500, elapsedNowMs: () => 0 });
    assert.equal(finished.budgetExhausted, false); assert.equal(finished.flaggedReview, 1);
    for (const ref of refs) {
      const a = (await ref.get()).data()!;
      assert.equal(a.state, 'authorised'); assert.equal(a.needsReview, true); assert.equal(a.updatedAtMs, nowMs);
    }
    console.log('✓ elapsed budget exhaustion reports partial sweep work and the next run finishes with frozen business time');
  } finally { await deleteApp(app); }
}

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped allocation emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  await sweepBudgetScenario();
  const prefix = `alloc-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId: 'demo-sanad' }, prefix), db = getFirestore(app);
  const now = cairoAt('2026-11-23', '10:00'), roleId = 'eng_civil';
  let seq = 0;
  const id = () => `${prefix}-${++seq}`;
  const oldConfig = await db.doc('sanad_config/alloc').get();
  const config = async (over: Partial<typeof DEFAULT_ALLOC_CONFIG> = {}) => db.doc('sanad_config/alloc').set({ ...DEFAULT_ALLOC_CONFIG, enabled: true, ...over });
  async function customer(test = false, track: Subscription['track'] = 'engineering') {
    const convId = id(), start = now - 100 * DAY_MS, end = now + 500 * DAY_MS;
    const sub: Subscription = { ...emptySubscription({ convId, transport: 'sim', gatewayConversationId: null, session: null, sim: null, test }, start),
      status: 'active', track, startedAtMs: start, endsAtMs: end, periods: [{ activationId: id(), planId: null, priceEgp: null,
        startMs: start, endMs: end, kind: 'new', by: prefix,
        guarantee: { type: track === 'accounting' ? 'kits_or_sends' : 'email_sends', target: 30, count: 0, approvedSends: 0, interviewReported: false } }] };
    await db.doc(`sanad_subscriptions/${convId}`).set(sub);
    await db.doc(`sanad_conversations/${convId}`).set({ subjectId: convId, state: { ...initialFunnelState({ nowMs: start }), owner: 'sanad', stage: 'active',
      profileConfirmedAtMs: start, master: { status: 'approved', hash: 'synthetic-master-hash', version: 1, failures: 0, editRounds: 0 },
      profile: { track: 'engineering', roleIds: [roleId], years: 4, cityText: 'القاهرة', governorate: 'cairo', metro: 'greater_cairo',
        gender: 'male', militaryStatus: 'completed', nationality: 'EG', certificates: [], skills: ['autocad'],
        currentEmployer: null, summaryAr: 'عميل تجريبي', facts: [] },
      applyConsent: { decision: 'granted', version: 'test', atMs: start, inboundId: id(), reply: '1' } } });
    await db.doc('sanad_oauth_tokens/' + convId).set({ status: 'connected', subjectId: convId });
    return convId;
  }
  async function employer() { const emp = id(); await db.doc(`sanad_employers/${emp}`).set({ provisional: false }); return emp; }
  async function vacancy(over: { employerId?: string; channel?: 'email' | 'kit'; inbox?: string } = {}) {
    const vacancyId = id(), sourcePostingId = id(), emp = over.employerId ?? await employer(), channel = over.channel ?? 'email';
    const member = { disposition: channel === 'email' ? 'email_auto' : 'kit', channel: channel === 'email' ? 'email' : 'site' };
    await db.doc(`sanad_vacancies/${vacancyId}`).set({ employerId: emp, roleId, track: 'engineering', eligible: true,
      earliestMs: now, governorate: 'cairo', metro: 'greater_cairo', seniority: 'mid_3_5', skills: ['autocad'],
      employerNameKeys: ['synthetic employer'],
      requirements: { version: 'req-v1', source: 'code', gender: null, militaryRequired: false, nationalities: null,
        minYears: 1, maxYears: 5, certificates: [], preferredCertificates: [], residency: null, other: [], conflicts: [] },
      eligibleEmail: channel === 'email', eligibleKit: channel === 'kit', ambiguousIdentity: false, confidential: false, members: { [sourcePostingId]: member } });
    await db.doc(`sanad_postings/${sourcePostingId}`).set({ ...member, vacancyId, applyEmail: channel === 'email' ? over.inbox ?? `hr@${emp}.test` : null,
      applyUrl: channel === 'kit' ? 'https://example.test/apply' : null, updatedAtMs: now });
    return { vacancyId, sourcePostingId, employerId: emp, channel };
  }
  type V = Awaited<ReturnType<typeof vacancy>>;
  const reserve = (convId: string, v: V, at = now) => reserveAllocation(db, { convId, ...v, score: 80, tieBreak: convId, policyVersion: 'test-v1', runId: prefix, nowMs: at });
  function reserved(r: ReserveResult): string { assert(r.status === 'reserved', JSON.stringify(r)); return r.allocId; }
  const allocation = async (allocId: string) => (await db.doc(`${ALLOC_COL.allocations}/${allocId}`).get()).data() as Allocation;
  const subscription = async (convId: string) => (await db.doc(`sanad_subscriptions/${convId}`).get()).data() as Subscription;
  const application = async (allocId: string) => (await allocation(allocId)).applicationId;
  const approve = async (allocId: string, atMs = now) => markApproved(db, await application(allocId), { mode: 'customer', by: prefix, atMs });
  async function offer(v?: V, convId?: string, at = now) {
    const c = convId ?? await customer(), job = v ?? await vacancy();
    return { allocId: reserved(await reserve(c, job, at)), convId: c, v: job };
  }
  async function send(allocId: string, at = now) {
    await approve(allocId, at);
    const a = await authoriseSend(db, allocId, { owner: prefix, nowMs: at });
    assert(a.status === 'authorised', JSON.stringify(a));
    assert.equal((await completeSend(db, allocId, { fence: a.fence, result: 'sent', sendRef: id(), nowMs: at })).status, 'updated');
    return a;
  }
  const sweep = (nowMs: number) => sweepAllocations(db, { nowMs, budgetMs: 60_000, limit: 500, elapsedNowMs: () => 0 });
  try {
    await config();
    // Legacy vacancy members contain only disposition/channel; full dropped postings retain safety evidence.
    for (const channel of ['email', 'kit'] as const) {
      const v = await vacancy({ channel }), c = await customer();
      const p = (await db.doc(`sanad_postings/${v.sourcePostingId}`).get()).data()!;
      const badId = id();
      await db.doc(`sanad_vacancies/${v.vacancyId}`).update({ [`members.${badId}`]: { disposition: 'drop', channel: null } });
      await db.doc(`sanad_postings/${badId}`).set({ ...p, disposition: 'drop', channel: null, flags: ['fee_request'] });
      assert.deepEqual(await reserve(c, v), { status: 'refused', reason: 'unsafe_route' });
      await db.doc(`sanad_postings/${badId}`).update({ applyEmail: 'unrelated@synthetic.test', applyUrl: 'https://synthetic.test/other' });
      const clean = await reserve(c, v);
      assert.equal(clean.status, 'reserved', 'unrelated fee route remains isolated');
      if (clean.status === 'reserved') await releaseAllocation(db, clean.allocId, { reason: 'admin', by: prefix, atMs: now });
    }
    const saved = await saveAllocConfig(db, { ...DEFAULT_ALLOC_CONFIG, enabled: true }, { by: prefix, nowMs: now });
    assert(saved.ok); assert.equal((await readAllocConfig(db)).updatedBy, prefix);
    const audit = await db.collection('sanad_config_audit').where('doc', '==', 'alloc').where('by', '==', prefix).get();
    assert.equal(audit.size, 1); assert.equal(audit.docs[0].data().after.updatedAtMs, now);
    await db.doc('sanad_config/alloc').set({ perVacancy: 4 });
    assert.deepEqual(await readAllocConfig(db), DEFAULT_ALLOC_CONFIG);
    await config();

    const freshCustomer = await customer(), freshRef = db.doc(`sanad_conversations/${freshCustomer}`);
    await freshRef.update({ 'state.erasureRequestedAtMs': now - 100, 'state.freshStartAtMs': now - 50,
      purge: { dueAtMs: now - 100, reason: 'erasure' } });
    const freshJob = await vacancy();
    const freshAlloc = reserved(await reserve(freshCustomer, freshJob));
    assert.deepEqual(await markApproved(db, await application(freshAlloc),
      { mode: 'customer', by: prefix, atMs: now, convId: freshCustomer }), { status: 'updated' });
    await freshRef.update({ 'state.erasureRequestedAtMs': now });
    assert.deepEqual(await markApproved(db, await application(freshAlloc),
      { mode: 'customer', by: prefix, atMs: now, convId: freshCustomer }), { status: 'refused', reason: 'funnel_paused' });
    assert.deepEqual(await reserve(freshCustomer, await vacancy()), { status: 'refused', reason: 'funnel_inactive' });
    console.log('✓ fresh consent lifts allocation erasure barrier and a second erasure blocks again');

    // #180: a colleague holds the chat, so the job is kept for the list but nothing is approved until the chat is back.
    const heldCustomer = await customer(), heldRef = db.doc(`sanad_conversations/${heldCustomer}`);
    await heldRef.update({ 'state.owner': 'human', 'state.handoff': { reason: 'moderator', atMs: now, inboundId: null, resumeStage: 'active' } });
    const heldAlloc = reserved(await reserve(heldCustomer, await vacancy()));
    assert.deepEqual(await markApproved(db, await application(heldAlloc),
      { mode: 'customer', by: prefix, atMs: now, convId: heldCustomer }), { status: 'refused', reason: 'funnel_paused' });
    await heldRef.update({ 'state.stage': 'paywall' });
    assert.deepEqual(await reserve(heldCustomer, await vacancy()), { status: 'refused', reason: 'funnel_inactive' });
    console.log('✓ a chat a colleague holds still gets its jobs reserved, never approved');
    const full = await vacancy();
    for (let i = 0; i < 3; i++) reserved(await reserve(await customer(), full));
    assert.deepEqual(await reserve(await customer(), full), { status: 'refused', reason: 'vacancy_full' });
    const emp = await employer(), one = await vacancy({ employerId: emp }), two = await vacancy({ employerId: emp });
    for (const v of [one, one, two]) reserved(await reserve(await customer(), v));
    assert.deepEqual(await reserve(await customer(), two), { status: 'refused', reason: 'employer_role_full' });
    const activeEmp = await employer(), activeC = await customer();
    await offer(await vacancy({ employerId: activeEmp }), activeC);
    assert.deepEqual(await reserve(activeC, await vacancy({ employerId: activeEmp })), { status: 'refused', reason: 'employer_role_active' });
    const dayC = await customer();
    for (let i = 0; i < 5; i++) await offer(undefined, dayC);
    assert.deepEqual(await reserve(dayC, await vacancy()), { status: 'refused', reason: 'customer_day_full' });
    console.log('✓ vacancy, employer-role, active employer-role and daily reservation caps');

    const reapply = await offer(await vacancy({ channel: 'kit' }));
    await deliverKit(db, await application(reapply.allocId), { deliveryRef: id(), atMs: now });
    const newJob = await vacancy({ employerId: reapply.v.employerId, channel: 'kit' });
    await db.doc(`sanad_vacancies/${newJob.vacancyId}`).update({ earliestMs: now + 59 * DAY_MS });
    assert.deepEqual(await reserve(reapply.convId, newJob, now + 59 * DAY_MS), { status: 'refused', reason: 'reapply_window' });
    reserved(await reserve(reapply.convId, newJob, now + 61 * DAY_MS));

    const commonInbox = `shared@${id()}.test`;
    for (let i = 0; i < 10; i++) {
      const item = await offer(await vacancy({ inbox: commonInbox }));
      await send(item.allocId, now + i * 60_000);
    }
    const inbox11 = await offer(await vacancy({ inbox: commonInbox })); await approve(inbox11.allocId);
    assert.deepEqual(await authoriseSend(db, inbox11.allocId, { owner: prefix, nowMs: now + 20 * 60_000 }), { status: 'deferred', reason: 'inbox_cap' });
    assert.equal((await authoriseSend(db, inbox11.allocId, { owner: prefix, nowMs: now + 7 * DAY_MS })).status, 'authorised');
    await config({ perCustomerDayReservations: 10 });
    const sendC = await customer();
    for (let i = 0; i < 5; i++) { const item = await offer(undefined, sendC); await send(item.allocId); }
    const sixth = await offer(undefined, sendC); await approve(sixth.allocId);
    assert.deepEqual(await authoriseSend(db, sixth.allocId, { owner: prefix, nowMs: now }), { status: 'deferred', reason: 'customer_day_cap' });
    await config();
    const hours = await offer(); await approve(hours.allocId);
    for (const at of [cairoAt('2026-11-23', '08:59'), cairoAt('2026-11-27', '10:00')])
      assert.deepEqual(await authoriseSend(db, hours.allocId, { owner: prefix, nowMs: at }), { status: 'deferred', reason: 'outside_hours' });
    // A temporary hand-off to the team only waits; an in-flight send is never released blindly.
    const paused = await offer(); await approve(paused.allocId);
    await db.doc(`sanad_conversations/${paused.convId}`).update({ 'state.owner': 'human' });
    assert.deepEqual(await authoriseSend(db, paused.allocId, { owner: prefix, nowMs: now }), { status: 'deferred', reason: 'funnel_paused' });
    assert.equal((await allocation(paused.allocId)).state, 'reserved');
    await db.doc(`sanad_conversations/${paused.convId}`).update({ 'state.owner': 'sanad' });
    assert.equal((await authoriseSend(db, paused.allocId, { owner: prefix, nowMs: now })).status, 'authorised');
    assert.deepEqual(await releaseAllocation(db, paused.allocId, { reason: 'admin', by: prefix, atMs: now }),
      { status: 'refused', reason: 'in_flight_use_review' });
    console.log('✓ rolling inbox window, customer sends, Cairo hours and reapply day 59/61');

    const bad = await vacancy(); await db.doc(`sanad_vacancies/${bad.vacancyId}`).update({ ambiguousIdentity: true });
    assert.deepEqual(await reserve(await customer(), bad), { status: 'refused', reason: 'ambiguous_identity' });
    const missing = await vacancy({ employerId: id() });
    assert.deepEqual(await reserve(await customer(), missing), { status: 'refused', reason: 'ambiguous_identity' });
    const loopA = await employer(), loopB = await employer();
    await db.doc(`sanad_employers/${loopA}`).update({ mergedInto: loopB }); await db.doc(`sanad_employers/${loopB}`).update({ mergedInto: loopA });
    assert.deepEqual(await reserve(await customer(), await vacancy({ employerId: loopA })), { status: 'refused', reason: 'ambiguous_identity' });
    const chain = await Promise.all(Array.from({ length: 7 }, employer));
    for (let i = 0; i < 6; i++) await db.doc(`sanad_employers/${chain[i]}`).update({ mergedInto: chain[i + 1] });
    assert.equal(await db.runTransaction(tx => resolveCanonicalEmployer(db, tx, chain[1])), chain[6]);
    assert.equal(await db.runTransaction(tx => resolveCanonicalEmployer(db, tx, chain[0])), null);
    const conflict = await vacancy(), other = id();
    await db.doc(`sanad_vacancies/${conflict.vacancyId}`).update({ [`members.${other}`]: { disposition: 'email_auto', channel: 'email' } });
    await db.doc(`sanad_postings/${other}`).set({ vacancyId: conflict.vacancyId, disposition: 'email_auto', channel: 'email', applyEmail: 'other@example.test' });
    assert.deepEqual(await reserve(await customer(), conflict), { status: 'refused', reason: 'conflicting_contacts' });
    const scopes = await vacancy();
    for (const test of [false, true]) for (let i = 0; i < 3; i++) reserved(await reserve(await customer(test), scopes));
    await config({ includeTest: false });
    assert.deepEqual(await reserve(await customer(true), await vacancy()), { status: 'refused', reason: 'test_excluded' });
    await config();
    console.log('✓ ambiguous/missing/cyclic identities, five-hop limit, conflicting inboxes and isolated test scope');

    const sameC = await customer(), sameV = await vacancy();
    const same = await Promise.all([reserve(sameC, sameV), reserve(sameC, sameV)]);
    assert.deepEqual(same.map(r => r.status).sort(), ['already', 'reserved']);
    const raceV = await vacancy(), raceCs = await Promise.all(Array.from({ length: 4 }, () => customer()));
    const race = await Promise.all(raceCs.map(c => reserve(c, raceV)));
    assert.equal(race.filter(r => r.status === 'reserved').length, 3);
    assert.equal(race.filter(r => r.status === 'refused' && r.reason === 'vacancy_full').length, 1);
    const lease = await offer(); await approve(lease.allocId);
    const authorised = await authoriseSend(db, lease.allocId, { owner: prefix, nowMs: now, leaseMs: 1000 }); assert.equal(authorised.status, 'authorised');
    await Promise.all([authoriseSend(db, lease.allocId, { owner: 'racer', nowMs: now + 1000 }), sweep(now + 1000)]);
    assert.equal((await allocation(lease.allocId)).state, 'authorised'); assert.equal((await allocation(lease.allocId)).needsReview, true);
    console.log('✓ concurrent idempotent reservation, last-slot race and expired lease versus sweep');

    // Working hours have an exclusive end. Use the last permitted millisecond before 23:59,
    // then 00:01 the next day; 23:59 itself must defer under any valid HH:MM end setting.
    await config({ workStartLocal: '00:00', workEndLocal: '23:59' });
    const midnightC = await customer(), late = await offer(undefined, midnightC), early = await offer(undefined, midnightC);
    await approve(late.allocId); await approve(early.allocId);
    assert.equal((await authoriseSend(db, late.allocId, { owner: prefix, nowMs: cairoAt('2026-11-23', '23:59') - 1 })).status, 'authorised');
    assert.equal((await authoriseSend(db, early.allocId, { owner: prefix, nowMs: cairoAt('2026-11-24', '00:01') })).status, 'authorised');
    for (const ymd of ['2026-11-23', '2026-11-24']) assert.equal((await db.doc(`${ALLOC_COL.customerDay}/${customerDayKey('live', midnightC, ymd)}`).get()).data()!.sends, 1);
    await config();
    const thursday = await offer(undefined, undefined, cairoAt('2026-11-26', '20:00'));
    assert.equal((await allocation(thursday.allocId)).digestYmd, '2026-11-29');

    const once = await offer(), auth = await send(once.allocId);
    assert.equal((await completeSend(db, once.allocId, { fence: auth.fence, result: 'sent', nowMs: now })).status, 'stale');
    const g = (await subscription(once.convId)).periods[0].guarantee!;
    assert.equal(g.count, 1); assert.equal(g.approvedSends, 1);
    await Promise.all([recordOutcome(db, once.allocId, { kind: 'interview', atMs: now }), recordOutcome(db, once.allocId, { kind: 'interview', atMs: now })]);
    assert.equal((await subscription(once.convId)).periods[0].guarantee!.interviewReported, true);
    const unknown = await offer(); await approve(unknown.allocId);
    const ua = await authoriseSend(db, unknown.allocId, { owner: prefix, nowMs: now }); assert(ua.status === 'authorised');
    await completeSend(db, unknown.allocId, { fence: ua.fence, result: 'ambiguous', nowMs: now });
    assert.equal((await allocation(unknown.allocId)).needsReview, true);
    assert((await db.doc(`${ALLOC_COL.vacancy}/${scopedKey('live', unknown.v.vacancyId)}`).get()).data()!.holders[unknown.allocId]);
    assert.deepEqual(await authoriseSend(db, unknown.allocId, { owner: 'retry', nowMs: now + 1 }), { status: 'deferred', reason: 'needs_review' });
    await sweep(now + DAY_MS); assert.equal((await allocation(unknown.allocId)).state, 'authorised');
    await resolveReview(db, unknown.allocId, { verdict: 'not_sent', by: prefix, nowMs: now + DAY_MS });
    assert.equal((await allocation(unknown.allocId)).releaseReason, 'send_failed');
    assert(!(await db.doc(`${ALLOC_COL.vacancy}/${scopedKey('live', unknown.v.vacancyId)}`).get()).data()!.holders[unknown.allocId]);
    const reviewSent = await offer(); await approve(reviewSent.allocId);
    const reviewAuth = await authoriseSend(db, reviewSent.allocId, { owner: prefix, nowMs: now }); assert(reviewAuth.status === 'authorised');
    assert.deepEqual(await authoriseSend(db, reviewSent.allocId, { owner: 'other', nowMs: now }), { status: 'deferred', reason: 'live_lease' });
    await completeSend(db, reviewSent.allocId, { fence: reviewAuth.fence, result: 'ambiguous', nowMs: now });
    await resolveReview(db, reviewSent.allocId, { verdict: 'sent', by: prefix, nowMs: now });
    assert.equal((await allocation(reviewSent.allocId)).state, 'consumed');
    assert.equal((await subscription(reviewSent.convId)).periods[0].guarantee!.count, 1);
    assert.equal((await resolveReview(db, reviewSent.allocId, { verdict: 'sent', by: prefix, nowMs: now })).status, 'refused');
    console.log('✓ midnight counters, Sunday digest, exactly-once send/guarantee and ambiguous review holds');

    for (const track of ['accounting', 'engineering'] as const) {
      const kit = await offer(await vacancy({ channel: 'kit' }), await customer(false, track)), deliveryRef = id();
      const kitApplication = await application(kit.allocId);
      await markDigestDelivered(db, [kitApplication], { atMs: now });
      assert.equal((await deliverKit(db, kitApplication, { deliveryRef, atMs: cairoAt('2026-11-23', '20:00') })).status, 'updated');
      assert.equal((await deliverKit(db, kitApplication, { deliveryRef, atMs: now + DAY_MS })).status, 'already');
      const results = await Promise.all([reportKitSubmission(db, kitApplication, { itemRef: 'item-2', atMs: now }), reportKitSubmission(db, kitApplication, { itemRef: 'item-2', atMs: now })]);
      assert.deepEqual(results.map(r => r.status).sort(), ['already', 'updated']);
      assert.equal((await allocation(kit.allocId)).submission!.itemRef, 'item-2');
      assert.equal((await subscription(kit.convId)).periods[0].guarantee!.count, track === 'accounting' ? 1 : 0);
    }
    const testSend = await offer(undefined, await customer(true)); await send(testSend.allocId);
    assert.equal((await subscription(testSend.convId)).periods[0].guarantee!.count, 0);

    // Real employer folds: two provisional identities, four consumed entries plus a later reserved item.
    const name1 = `${prefix} alpha`, name2 = `${prefix} beta`, domain = `${id()}.test`;
    const x1 = (await resolveEmployer(db, { nameKey: normalizeCompany(name1).key, websiteDomains: [], applyDomain: null })).employerId!;
    const x2 = (await resolveEmployer(db, { nameKey: normalizeCompany(name2).key, websiteDomains: [], applyDomain: null })).employerId!;
    const y = (await resolveEmployer(db, { nameKey: null, websiteDomains: [domain], applyDomain: null }, { curatedKnown: true })).employerId!;
    for (const empId of [x1, x2]) for (let i = 0; i < 2; i++) await send((await offer(await vacancy({ employerId: empId }))).allocId, now + i);
    const later = await offer(await vacancy({ employerId: x2 }), undefined, now + 10); await approve(later.allocId, now + 10);
    const testMerge = await offer(await vacancy({ employerId: x1 }), await customer(true));
    const forged = await resolveEmployer(db, { nameKey: normalizeCompany(name1).key, websiteDomains: [domain], applyDomain: null });
    assert(forged.ambiguous, 'poster metadata cannot fold a provisional ledger');
    assert.equal((await db.doc(`sanad_employers/${x1}`).get()).data()?.mergedInto, undefined);
    assert.equal((await db.doc(`${ALLOC_COL.employer}/${scopedKey('live', x1)}`).get()).data()?.mergedInto, undefined);
    for (const name of [name1, name2]) {
      await upsertPosting(db, normalizePosting({ source: 'jsearch', sourceJobId: id(), observedAtMs: now + 20,
        title: 'Civil Engineer', employerName: name, employerWebsite: `https://${domain}`, publisher: null,
        locationText: 'Cairo', description: `Civil engineer. Send CV to jobs@${domain}`, ageLabel: 'today', postedAtMs: null,
        applyOptions: [{ publisher: null, url: `https://${domain}/jobs` }], applyLink: null }), { nowMs: now + 20, mx: { [domain]: 'ok' }, curatedKnown: true });
    }
    const merged = (await db.doc(`${ALLOC_COL.employer}/${scopedKey('live', y)}`).get()).data() as EmployerLedger;
    assert.equal(merged.roles[roleId].filter(e => e.state === 'consumed').length, 4);
    assert.equal(merged.roles[roleId].length, 5);
    for (const x of [x1, x2]) for (const scope of ['live', 'test'] as const) {
      const tombstone = (await db.doc(`${ALLOC_COL.employer}/${scopedKey(scope, x)}`).get()).data()!;
      assert.equal(tombstone.mergedInto, y); assert.deepEqual(tombstone.roles, {}); assert.deepEqual(tombstone.applied, {});
    }
    const testMerged = (await db.doc(`${ALLOC_COL.employer}/${scopedKey('test', y)}`).get()).data() as EmployerLedger;
    assert(testMerged.applied[appliedKey(testMerge.convId, roleId)].activeAllocIds.includes(testMerge.allocId));
    assert.deepEqual(await reserve(await customer(), await vacancy({ employerId: y })), { status: 'refused', reason: 'employer_role_full' });
    assert.deepEqual(await authoriseSend(db, later.allocId, { owner: prefix, nowMs: now + 30 }), { status: 'refused', reason: 'merged_over_cap' });
    assert.equal((await allocation(later.allocId)).employerId, x2, 'stored identity stays unchanged');
    console.log('✓ kits, idempotent submission and real upsert employer merge in both scopes');

    // Send-time invalidations release, whereas approval/hour/cap holds retain every slot.
    for (const change of ['subscription', 'stop', 'consent', 'source', 'inbox', 'conflict'] as const) {
      const item = await offer(); await approve(item.allocId);
      if (change === 'subscription') await db.doc(`sanad_subscriptions/${item.convId}`).update({ status: 'ended' });
      if (change === 'stop') await db.doc(`sanad_conversations/${item.convId}`).update({ 'state.stoppedAtMs': now });
      if (change === 'consent') await db.doc(`sanad_conversations/${item.convId}`).update({ 'state.applyConsent.decision': 'refused' });
      if (change === 'source') await db.doc(`sanad_postings/${item.v.sourcePostingId}`).update({ disposition: 'drop' });
      if (change === 'inbox') await db.doc(`sanad_postings/${item.v.sourcePostingId}`).update({ applyEmail: 'changed@example.test' });
      if (change === 'conflict') {
        const contact = id();
        await db.doc(`sanad_vacancies/${item.v.vacancyId}`).update({ [`members.${contact}`]: { disposition: 'email_auto', channel: 'email' } });
        await db.doc(`sanad_postings/${contact}`).set({ vacancyId: item.v.vacancyId, disposition: 'email_auto', channel: 'email', applyEmail: 'changed@example.test' });
      }
      const expected = change === 'subscription' ? 'subscription_inactive' : change === 'stop' || change === 'consent' ? 'declined' : 'vacancy_changed';
      assert.deepEqual(await authoriseSend(db, item.allocId, { owner: prefix, nowMs: now }), { status: 'refused', reason: expected });
      assert.equal((await allocation(item.allocId)).releaseReason, expected);
    }
    const unapprovedHold = await offer();
    assert.deepEqual(await authoriseSend(db, unapprovedHold.allocId, { owner: prefix, nowMs: now }), { status: 'deferred', reason: 'not_approved' });
    const ack = await offer(), unapproved = await offer(), kitTimeout = await offer(await vacancy({ channel: 'kit' }));
    // Keep the existing offered-reservation assertion below: this delivered offer keeps counting,
    // while the separate, unoffered `ack` reservation must now be refunded.
    const offeredAlongsideAck = await offer(undefined, ack.convId);
    await markDigestDelivered(db, [await application(offeredAlongsideAck.allocId)], { atMs: now });
    assert.equal((await db.doc(`${ALLOC_COL.customerDay}/${customerDayKey('live', ack.convId, '2026-11-23')}`).get()).data()!.reservations, 2);
    await markDigestDelivered(db, [await application(unapproved.allocId), await application(kitTimeout.allocId)], { atMs: now });
    await markDigestDelivered(db, [await application(unapproved.allocId)], { atMs: now + 1 });
    assert.equal((await allocation(unapproved.allocId)).digestDeliveredAtMs, now);
    await sweep(cairoAt('2026-11-24', '00:01'));
    assert.equal((await allocation(ack.allocId)).releaseReason, 'ack_timeout');
    assert.equal((await allocation(unapproved.allocId)).releaseReason, 'unapproved');
    assert.equal((await allocation(kitTimeout.allocId)).releaseReason, 'kit_undelivered');
    const oldApplicationId = (await allocation(ack.allocId)).applicationId;
    const again = await reserve(ack.convId, ack.v, now + DAY_MS); assert(again.status === 'reserved'); assert.equal(again.version, 2);
    assert.notEqual((await allocation(ack.allocId)).applicationId, oldApplicationId);
    assert.equal((await db.doc(`${ALLOC_COL.customerDay}/${customerDayKey('live', ack.convId, '2026-11-23')}`).get()).data()!.reservations, 1,
      'a release never refunds an offered reservation');
    const declined = await offer();
    await releaseAllocation(db, declined.allocId, { reason: 'declined', by: prefix, atMs: now });
    assert.equal((await releaseAllocation(db, declined.allocId, { reason: 'admin', by: prefix, atMs: now })).status, 'already');
    assert.deepEqual(await reserve(declined.convId, declined.v), { status: 'refused', reason: 'final_release' });
    console.log('✓ send-time invalidations, deferred approval, sweep deadlines and versioned re-offers');

    // F1: kits re-check every eligibility boundary, without requiring email consent or working hours.
    for (const change of ['subscription', 'scope', 'stop', 'erasure', 'source', 'channel', 'human', 'stage'] as const) {
      const item = await offer(await vacancy({ channel: 'kit' })), appId = await application(item.allocId);
      if (change === 'subscription') await db.doc(`sanad_subscriptions/${item.convId}`).update({ status: 'ended' });
      if (change === 'scope') await db.doc(`sanad_subscriptions/${item.convId}`).update({ test: true });
      if (change === 'stop') await db.doc(`sanad_conversations/${item.convId}`).update({ 'state.stoppedAtMs': now });
      if (change === 'erasure') await db.doc(`sanad_conversations/${item.convId}`).update({ 'state.erasureRequestedAtMs': now });
      if (change === 'source') await db.doc(`sanad_postings/${item.v.sourcePostingId}`).update({ disposition: 'drop' });
      if (change === 'channel') await db.doc(`sanad_vacancies/${item.v.vacancyId}`).update({ eligibleKit: false });
      if (change === 'human') await db.doc(`sanad_conversations/${item.convId}`).update({ 'state.owner': 'human' });
      if (change === 'stage') await db.doc(`sanad_conversations/${item.convId}`).update({ 'state.stage': 'handoff' });
      const paused = change === 'human' || change === 'stage';
      const before = await allocation(item.allocId);
      const ledgerRef = db.doc(`${ALLOC_COL.employer}/${scopedKey('live', item.v.employerId)}`), ledgerBefore = (await ledgerRef.get()).data();
      const expected = paused ? 'funnel_paused' : change === 'subscription' || change === 'scope' ? 'subscription_inactive'
        : change === 'stop' || change === 'erasure' ? 'declined' : 'vacancy_changed';
      assert.deepEqual(await deliverKit(db, appId, { deliveryRef: id(), atMs: now }), { status: 'refused', reason: expected });
      if (paused) { assert.deepEqual(await allocation(item.allocId), before); assert.deepEqual((await ledgerRef.get()).data(), ledgerBefore); }
      else assert.equal((await allocation(item.allocId)).releaseReason, expected);
    }
    const noConsentKit = await offer(await vacancy({ channel: 'kit' }));
    await db.doc(`sanad_conversations/${noConsentKit.convId}`).update({ 'state.applyConsent.decision': 'refused' });
    await markDigestDelivered(db, [await application(noConsentKit.allocId)], { atMs: now });
    assert.equal((await deliverKit(db, await application(noConsentKit.allocId), { deliveryRef: id(), atMs: cairoAt('2026-11-23', '20:00') })).status, 'updated');
    // S2#4/S3#12: the pre-transport gate applies delivery's checks (and the kit's link) without writing anything.
    for (const change of ['none', 'link', 'moved', 'cap'] as const) {
      await config();
      const item = await offer(await vacancy({ channel: 'kit' })), appId = await application(item.allocId);
      await markDigestDelivered(db, [appId], { atMs: now });
      if (change === 'link') await db.doc(`sanad_postings/${item.v.sourcePostingId}`).update({ applyUrl: 'https://example.test/replaced' });
      if (change === 'moved') await db.doc(`sanad_postings/${item.v.sourcePostingId}`).update({ vacancyId: id() });
      if (change === 'cap') {
        const other = id();
        await db.doc(`${ALLOC_COL.vacancy}/${scopedKey('live', item.v.vacancyId)}`).update({
          [`holders.${other}`]: { convId: id(), state: 'delivered', atMs: now + 1 } });
        await config({ perVacancy: 1 });
      }
      const before = await allocation(item.allocId), at = cairoAt('2026-11-23', '20:00');
      const block = await db.runTransaction(tx => kitTransportBlock(db, tx, before, at, 'https://example.test/apply'));
      assert.equal(block, { none: null, link: 'route_changed', moved: 'vacancy_changed', cap: 'over_cap' }[change], change);
      assert.deepEqual(await allocation(item.allocId), before, `${change}: the gate never writes`);
    }
    await config();

    // F2/F13: an early reservation cannot jump ahead of applications merged in later, or a lowered vacancy cap.
    for (const channel of ['email', 'kit'] as const) for (const cap of ['merged_role', 'lowered_role', 'lowered_vacancy'] as const) {
      await config();
      const item = await offer(await vacancy({ channel }));
      if (channel === 'email') await approve(item.allocId);
      const empRef = db.doc(`${ALLOC_COL.employer}/${scopedKey('live', item.v.employerId)}`);
      const ledger = (await empRef.get()).data() as EmployerLedger;
      const count = cap === 'merged_role' ? 3 : 1;
      const extra = Array.from({ length: count }, (_, i) => ({ allocId: id(), convId: id(), atMs: now + 1,
        reservedAtMs: now + 1, state: (['authorised', 'consumed', 'delivered'] as const)[i] }));
      if (cap === 'lowered_vacancy') {
        await db.doc(`${ALLOC_COL.vacancy}/${scopedKey('live', item.v.vacancyId)}`).update({
          [`holders.${extra[0].allocId}`]: { convId: extra[0].convId, state: 'delivered', atMs: now + 1 },
        });
        await config({ perVacancy: 1 });
      } else {
        await empRef.set(mergeEmployerLedgers({ roles: { [roleId]: extra }, applied: {} }, ledger, now));
        if (cap === 'lowered_role') await config({ perEmployerRole30d: 1 });
      }
      const result = channel === 'email' ? await authoriseSend(db, item.allocId, { owner: prefix, nowMs: now + 2 })
        : await deliverKit(db, await application(item.allocId), { deliveryRef: id(), atMs: now + 2 });
      assert.deepEqual(result, { status: 'refused', reason: 'over_cap' });
      assert.equal((await allocation(item.allocId)).releaseReason, 'over_cap');
      // over_cap is re-offerable (an in-flight send may have caused it); the caps themselves still refuse here.
      const again = await reserve(item.convId, item.v);
      assert(again.status === 'refused' && again.reason !== 'final_release', JSON.stringify(again));
    }
    await config();
    // F3: merged applied entries block the same customer, even without an applied-map timestamp.
    for (const channel of ['email', 'kit'] as const) for (const state of ['authorised', 'consumed', 'delivered'] as const) {
      const item = await offer(await vacancy({ channel }));
      if (channel === 'email') await approve(item.allocId);
      const ref = db.doc(`${ALLOC_COL.employer}/${scopedKey('live', item.v.employerId)}`), ledger = (await ref.get()).data() as EmployerLedger;
      await ref.set(mergeEmployerLedgers({ roles: { [roleId]: [{ allocId: id(), convId: item.convId, state, atMs: now + 1 }] }, applied: {} }, ledger));
      const result = channel === 'email' ? await authoriseSend(db, item.allocId, { owner: prefix, nowMs: now + 2 })
        : await deliverKit(db, await application(item.allocId), { deliveryRef: id(), atMs: now + 2 });
      assert.deepEqual(result, { status: 'refused', reason: 'reapply_window' });
      assert.equal((await allocation(item.allocId)).releaseReason, 'vacancy_changed');
    }

    // F4: both ledgers move application timestamps while retaining reservation priority.
    for (const channel of ['email', 'kit'] as const) {
      const item = await offer(await vacancy({ channel })), appliedAt = now + 60_000;
      const checkTime = async (at: number, state: string) => {
        const e = ((await db.doc(`${ALLOC_COL.employer}/${scopedKey('live', item.v.employerId)}`).get()).data() as EmployerLedger).roles[roleId][0];
        const h = (await db.doc(`${ALLOC_COL.vacancy}/${scopedKey('live', item.v.vacancyId)}`).get()).data()!.holders[item.allocId];
        for (const entry of [e, h]) { assert.equal(entry.atMs, at); assert.equal(entry.reservedAtMs, now); assert.equal(entry.state, state); }
      };
      if (channel === 'email') {
        await approve(item.allocId);
        const auth = await authoriseSend(db, item.allocId, { owner: prefix, nowMs: appliedAt }); assert(auth.status === 'authorised');
        await checkTime(appliedAt, 'authorised');
        await completeSend(db, item.allocId, { fence: auth.fence, result: 'sent', nowMs: appliedAt + 1000 });
        // A late completion keeps the application time (authorisation), never the completion time.
        await checkTime(appliedAt, 'consumed');
      } else {
        assert.equal((await deliverKit(db, await application(item.allocId), { deliveryRef: id(), atMs: appliedAt })).status, 'updated');
        await checkTime(appliedAt, 'delivered');
      }
    }

    // Round 2: a late approval can't revive an unacknowledged item; a failed send frees the customer's claim on the
    // inbox; a test kit waits (no release) while the test scope is excluded.
    const ackLateItem = await offer();
    assert.deepEqual(await markApproved(db, await application(ackLateItem.allocId), { mode: 'customer', by: prefix, atMs: cairoAt('2026-11-23', '14:00') }),
      { status: 'refused', reason: 'ack_deadline' });
    const sharedInbox = `same@${id()}.test`, failC = await customer();
    const first = await offer(await vacancy({ inbox: sharedInbox }), failC); await approve(first.allocId);
    const firstAuth = await authoriseSend(db, first.allocId, { owner: prefix, nowMs: now }); assert(firstAuth.status === 'authorised');
    assert.equal((await completeSend(db, first.allocId, { fence: firstAuth.fence, result: 'failed_definite', nowMs: now })).status, 'updated');
    const second = await offer(await vacancy({ inbox: sharedInbox }), failC); await approve(second.allocId);
    assert.equal((await authoriseSend(db, second.allocId, { owner: prefix, nowMs: now })).status, 'authorised');
    const testKit = await offer(await vacancy({ channel: 'kit' }), await customer(true));
    await config({ includeTest: false });
    assert.deepEqual(await deliverKit(db, await application(testKit.allocId), { deliveryRef: id(), atMs: now }), { status: 'refused', reason: 'test_excluded' });
    assert.equal((await allocation(testKit.allocId)).state, 'reserved');
    await config();
    // F5/F6/F11: re-match policy, profile, freshness and CANONICAL aliases at every transaction boundary.
    const oldMatchConfig = await db.doc('sanad_config/match').get();
    try {
      for (const phase of ['reserve', 'email', 'kit'] as const) for (const change of ['profile', 'experience', 'location', 'current', 'excluded', 'policy', 'expired'] as const) {
        await db.doc('sanad_config/match').set({ minScore: 60 });
        const convId = await customer(), v = await vacancy({ channel: phase === 'kit' ? 'kit' : 'email' });
        const allocId = phase === 'reserve' ? null : reserved(await reserve(convId, v));
        if (phase === 'email') await approve(allocId!);
        const convRef = db.doc(`sanad_conversations/${convId}`), jobRef = db.doc(`sanad_vacancies/${v.vacancyId}`);
        if (change === 'profile') await convRef.update({ 'state.profile': null });
        if (change === 'experience') await jobRef.update({ 'requirements.minYears': 5 });
        if (change === 'location') await jobRef.update({ governorate: 'alexandria', metro: 'alexandria' });
        if (change === 'current' || change === 'excluded') {
          const aliasId = await employer();
          await db.doc(`sanad_employers/${aliasId}`).update({ mergedInto: v.employerId, names: [] });
          await db.doc(`sanad_employers/${v.employerId}`).update({ names: ['unique acme'] });
          await jobRef.update({ employerId: aliasId, employerNameKeys: [] });
          await convRef.update(change === 'current' ? { 'state.profile.currentEmployer': 'unique acme' }
            : { 'state.onboarding.answers.excludedEmployers': ['unique acme'] });
        }
        if (change === 'policy') { await jobRef.update({ skills: ['excel'] }); await db.doc('sanad_config/match').set({ minScore: 95 }); }
        if (change === 'expired') await jobRef.update({ earliestMs: now - 10 * DAY_MS - 1 });
        const result = phase === 'reserve' ? await reserve(convId, v) : phase === 'email'
          ? await authoriseSend(db, allocId!, { owner: prefix, nowMs: now })
          : await deliverKit(db, await application(allocId!), { deliveryRef: id(), atMs: now });
        assert.deepEqual(result, { status: 'refused', reason: phase === 'reserve' ? 'match_changed' : 'vacancy_changed' }, `${phase}/${change}`);
        if (allocId) assert.equal((await allocation(allocId)).releaseReason, 'vacancy_changed');
      }
    } finally { await db.doc('sanad_config/match').set(oldMatchConfig.exists ? oldMatchConfig.data()! : {}); }

    // F7: old callbacks cannot affect a re-offer, including already-delivered kit callbacks.
    const versioned = await offer(), version1 = await application(versioned.allocId);
    await releaseAllocation(db, versioned.allocId, { reason: 'ack_timeout', by: prefix, atMs: now });
    reserved(await reserve(versioned.convId, versioned.v, now + 1));
    assert.deepEqual(await markApproved(db, version1, { mode: 'customer', by: prefix, atMs: now + 2 }), { status: 'refused', reason: 'stale_version' });
    await markDigestDelivered(db, [version1], { atMs: now + 2 });
    assert.equal((await allocation(versioned.allocId)).digestDeliveredAtMs, null);
    await markDigestDelivered(db, [await application(versioned.allocId)], { atMs: now + 3 });
    assert.equal((await allocation(versioned.allocId)).digestDeliveredAtMs, now + 3);
    const versionedKit = await offer(await vacancy({ channel: 'kit' })), kitV1 = await application(versionedKit.allocId);
    await releaseAllocation(db, versionedKit.allocId, { reason: 'kit_undelivered', by: prefix, atMs: now });
    reserved(await reserve(versionedKit.convId, versionedKit.v, now + 1));
    assert.deepEqual(await deliverKit(db, kitV1, { deliveryRef: 'same', atMs: now + 2 }), { status: 'refused', reason: 'stale_version' });
    assert.equal((await deliverKit(db, await application(versionedKit.allocId), { deliveryRef: 'same', atMs: now + 2 })).status, 'updated');
    assert.deepEqual(await deliverKit(db, kitV1, { deliveryRef: 'same', atMs: now + 3 }), { status: 'refused', reason: 'stale_version' });
    assert.deepEqual(await reportKitSubmission(db, kitV1, { itemRef: id(), atMs: now + 3 }), { status: 'refused', reason: 'stale_version' });
    assert.equal((await allocation(versionedKit.allocId)).submission, null);

    // F8: deadline checks work without sweep; approval itself acknowledges the digest.
    const lateAck = await offer(), ackAt = (await allocation(lateAck.allocId)).ackDeadlineMs;
    await markDigestDelivered(db, [await application(lateAck.allocId)], { atMs: ackAt });
    assert.equal((await allocation(lateAck.allocId)).digestDeliveredAtMs, null);
    assert.deepEqual(await authoriseSend(db, lateAck.allocId, { owner: prefix, nowMs: ackAt }), { status: 'refused', reason: 'ack_timeout' });
    const approvedAck = await offer(); await approve(approvedAck.allocId);
    assert.equal((await allocation(approvedAck.allocId)).digestDeliveredAtMs, now);
    assert.equal((await authoriseSend(db, approvedAck.allocId, { owner: prefix, nowMs: ackAt })).status, 'authorised');
    const lateApproval = await offer();
    await markDigestDelivered(db, [await application(lateApproval.allocId)], { atMs: now });
    assert.deepEqual(await authoriseSend(db, lateApproval.allocId, { owner: prefix, nowMs: (await allocation(lateApproval.allocId)).approvalDeadlineMs! }),
      { status: 'refused', reason: 'unapproved' });
    for (const acked of [false, true]) {
      const item = await offer(await vacancy({ channel: 'kit' }));
      if (acked) await markDigestDelivered(db, [await application(item.allocId)], { atMs: now });
      const atMs = acked ? (await allocation(item.allocId)).deliverDeadlineMs! : ackAt;
      const reason = acked ? 'kit_undelivered' : 'ack_timeout';
      assert.deepEqual(await deliverKit(db, await application(item.allocId), { deliveryRef: id(), atMs }), { status: 'refused', reason });
      assert.equal((await allocation(item.allocId)).releaseReason, reason);
    }

    // F9: late completion and review attribute both guarantee events to the actual authorisation period.
    for (const review of [false, true]) {
      const item = await offer(); await approve(item.allocId);
      const auth = await authoriseSend(db, item.allocId, { owner: prefix, nowMs: now }); assert(auth.status === 'authorised');
      const sub = await subscription(item.convId), first = { ...sub.periods[0], endMs: now + 1 };
      const second = { ...first, activationId: id(), startMs: now + 1, endMs: now + 500 * DAY_MS, guarantee: { ...first.guarantee!, count: 0, approvedSends: 0 } };
      await db.doc(`sanad_subscriptions/${item.convId}`).update({ periods: [first, second] });
      if (review) {
        await completeSend(db, item.allocId, { fence: auth.fence, result: 'ambiguous', nowMs: now + 2 });
        await resolveReview(db, item.allocId, { verdict: 'sent', by: prefix, nowMs: now + DAY_MS });
      } else await completeSend(db, item.allocId, { fence: auth.fence, result: 'sent', nowMs: now + DAY_MS });
      const periods = (await subscription(item.convId)).periods;
      assert.equal(periods[0].guarantee!.count, 1); assert.equal(periods[0].guarantee!.approvedSends, 1);
      assert.equal(periods[1].guarantee!.count, 0); assert.equal(periods[1].guarantee!.approvedSends, 0);
    }

    // F10: duplicate postings with different identities still share a customer/inbox fence in each scope.
    const inboxCustomer = await customer(), duplicateInbox = `duplicate@${id()}.test`;
    const firstInbox = await offer(await vacancy({ inbox: duplicateInbox }), inboxCustomer);
    const pendingInbox = await offer(await vacancy({ inbox: duplicateInbox }), inboxCustomer); await approve(pendingInbox.allocId);
    const inboxRef = db.doc(`${ALLOC_COL.inbox}/${scopedKey('live', inboxKeyFor(duplicateInbox))}`);
    await inboxRef.set({ sends: [], customers: { expired: now - 60 * DAY_MS, retained: now - 1 } });
    await send(firstInbox.allocId);
    assert.deepEqual((await inboxRef.get()).data()!.customers, { retained: now - 1, [inboxCustomer]: now });
    assert.deepEqual(await reserve(inboxCustomer, await vacancy({ inbox: duplicateInbox })), { status: 'refused', reason: 'customer_inbox_reapply' });
    assert.deepEqual(await authoriseSend(db, pendingInbox.allocId, { owner: prefix, nowMs: now }), { status: 'refused', reason: 'customer_inbox_reapply' });
    assert.equal((await allocation(pendingInbox.allocId)).releaseReason, 'vacancy_changed');
    const freshDuplicate = await vacancy({ inbox: duplicateInbox });
    await db.doc(`sanad_vacancies/${freshDuplicate.vacancyId}`).update({ earliestMs: now + 60 * DAY_MS });
    reserved(await reserve(inboxCustomer, freshDuplicate, now + 60 * DAY_MS));
    reserved(await reserve(await customer(true), await vacancy({ inbox: duplicateInbox })));
    const scopeC = await customer(true), scopeJob = await vacancy({ inbox: duplicateInbox });
    await db.doc(`${ALLOC_COL.inbox}/${scopedKey('live', inboxKeyFor(duplicateInbox))}`).set({ sends: [], customers: { [scopeC]: now } });
    reserved(await reserve(scopeC, scopeJob));

    // F12: the transaction fences every reservation, including idempotent calls from an obsolete run.
    const fencedC = await customer(), fencedV = await vacancy(), runYmd = id(), runRef = db.doc(`sanad_alloc_runs/${runYmd}`);
    const runFence = { runYmd, fence: 7, owner: prefix };
    const fencedInput = { convId: fencedC, ...fencedV, score: 100, tieBreak: 'fence', policyVersion: 'test', runId: prefix, nowMs: now, runFence };
    for (const over of [{ state: 'complete' }, { fence: 8 }, { owner: 'other' }, { leaseUntilMs: now }]) {
      await runRef.set({ state: 'leased', fence: 7, owner: prefix, leaseUntilMs: now + 1000, ...over });
      assert.deepEqual(await reserveAllocation(db, fencedInput), { status: 'refused', reason: 'lost_lease' });
    }
    await runRef.set({ state: 'leased', fence: 7, owner: prefix, leaseUntilMs: now + 1000 });
    const fencedId = reserved(await reserveAllocation(db, fencedInput));
    await runRef.update({ fence: 8 });
    assert.deepEqual(await reserveAllocation(db, fencedInput), { status: 'refused', reason: 'lost_lease' });
    assert.equal((await allocation(fencedId)).version, 1);
    await config();
    // Production regression: five unoffered morning reservations must not consume today's cap forever.
    for (const test of [false, true]) {
      const convId = await customer(test), scope = test ? 'test' : 'live', items = [];
      for (let n = 0; n < 5; n++) items.push(await offer(undefined, convId));
      const dayRef = db.doc(`${ALLOC_COL.customerDay}/${customerDayKey(scope, convId, '2026-11-23')}`);
      assert.equal((await dayRef.get()).data()?.reservations, 5);
      assert.deepEqual(await reserve(convId, await vacancy()), { status: 'refused', reason: 'customer_day_full' });
      const expiredAtMs = cairoAt('2026-11-23', '13:00');
      await sweep(expiredAtMs);
      for (const item of items) assert.equal((await allocation(item.allocId)).releaseReason, 'ack_timeout');
      assert.equal((await dayRef.get()).data()?.reservations, 0);
      await sweep(expiredAtMs);
      assert.equal((await releaseAllocation(db, items[0].allocId, { reason: 'ack_timeout', by: prefix, atMs: expiredAtMs })).status, 'already');
      assert.equal((await dayRef.get()).data()?.reservations, 0, 'repeat sweeps/releases cannot refund twice');
      // Extend today's booking window to exercise a real same-day re-reservation after the sweep.
      await config({ ackDeadlineLocal: '15:00' });
      const reoffered = reserved(await reserve(convId, items[0].v, expiredAtMs));
      assert.equal((await allocation(reoffered)).digestYmd, '2026-11-23');
      assert.equal((await allocation(reoffered)).version, 2);
      assert.equal((await dayRef.get()).data()?.reservations, 1);
      await config();
    }
    for (const offered of [false, true]) {
      const item = await offer(), dayRef = db.doc(`${ALLOC_COL.customerDay}/${customerDayKey('live', item.convId, '2026-11-23')}`);
      if (offered) await markDigestDelivered(db, [await application(item.allocId)], { atMs: now });
      else await send(item.allocId);
      const before = (await dayRef.get()).data();
      await sweep(cairoAt('2026-11-23', '18:00'));
      assert.deepEqual((await dayRef.get()).data(), before, 'delivered lists and sent applications retain their reservation count');
    }
    const zeroRefund = await offer(), zeroDayRef = db.doc(`${ALLOC_COL.customerDay}/${customerDayKey('live', zeroRefund.convId, '2026-11-23')}`);
    await zeroDayRef.update({ reservations: 0 });
    await releaseAllocation(db, zeroRefund.allocId, { reason: 'ack_timeout', by: prefix, atMs: now });
    assert.equal((await zeroDayRef.get()).data()?.reservations, 0, 'reservation refunds never go negative');
    console.log('✓ ack-timeout sweep refunds both scopes atomically and permits same-day re-reservation');
    console.log('✓ F1–F13 transactional eligibility, capacities, matching, versions, deadlines, attribution, inbox and run fences');
  } finally {
    await db.doc('sanad_config/alloc').set(oldConfig.exists ? oldConfig.data()! : DEFAULT_ALLOC_CONFIG);
    await deleteApp(app);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
