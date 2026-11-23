import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { DEFAULT_ALLOC_CONFIG, cairoAt, saveAllocConfig, readAllocConfig } from '../sanad/alloc/config';
import { ALLOC_COL, type Allocation, type EmployerLedger } from '../sanad/alloc/types';
import { appliedKey, customerDayKey, scopedKey } from '../sanad/alloc/keys';
import { DAY_MS } from '../sanad/alloc/decisions';
import { reserveAllocation, authoriseSend, completeSend, deliverKit, markApproved, markDigestDelivered,
  recordOutcome, releaseAllocation, reportKitSubmission, resolveCanonicalEmployer, resolveReview, sweepAllocations,
  type ReserveResult } from '../sanad/alloc/ledger';
import { emptySubscription } from '../sanad/plans/subscription';
import type { Subscription } from '../sanad/plans/types';
import { initialFunnelState } from '../sanad/funnel/engine';
import { resolveEmployer, upsertPosting } from '../sanad/jobs/store';
import { normalizePosting } from '../sanad/jobs/normalize';
import { normalizeCompany } from '../sanad/jobs/fingerprint';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped allocation emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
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
    await db.doc(`sanad_conversations/${convId}`).set({ state: { ...initialFunnelState({ nowMs: start }), owner: 'sanad', stage: 'active',
      applyConsent: { decision: 'granted', version: 'test', atMs: start, inboundId: id(), reply: '1' } } });
    return convId;
  }
  async function employer() { const emp = id(); await db.doc(`sanad_employers/${emp}`).set({ provisional: false }); return emp; }
  async function vacancy(over: { employerId?: string; channel?: 'email' | 'kit'; inbox?: string } = {}) {
    const vacancyId = id(), sourcePostingId = id(), emp = over.employerId ?? await employer(), channel = over.channel ?? 'email';
    const member = { disposition: channel === 'email' ? 'email_auto' : 'kit', channel: channel === 'email' ? 'email' : 'site' };
    await db.doc(`sanad_vacancies/${vacancyId}`).set({ employerId: emp, roleId, track: 'engineering', eligible: true,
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
  const approve = (allocId: string, atMs = now) => markApproved(db, allocId, { mode: 'customer', by: prefix, atMs });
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
  const sweep = (nowMs: number) => sweepAllocations(db, { nowMs, budgetMs: 60_000, limit: 500 });
  try {
    await config();
    const saved = await saveAllocConfig(db, { ...DEFAULT_ALLOC_CONFIG, enabled: true }, { by: prefix, nowMs: now });
    assert(saved.ok); assert.equal((await readAllocConfig(db)).updatedBy, prefix);
    const audit = await db.collection('sanad_config_audit').where('doc', '==', 'alloc').where('by', '==', prefix).get();
    assert.equal(audit.size, 1); assert.equal(audit.docs[0].data().after.updatedAtMs, now);
    await db.doc('sanad_config/alloc').set({ perVacancy: 4 });
    assert.deepEqual(await readAllocConfig(db), DEFAULT_ALLOC_CONFIG);
    await config();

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
    await deliverKit(db, reapply.allocId, { deliveryRef: id(), atMs: now });
    const newJob = await vacancy({ employerId: reapply.v.employerId, channel: 'kit' });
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
      assert.equal((await deliverKit(db, kit.allocId, { deliveryRef, atMs: cairoAt('2026-11-23', '20:00') })).status, 'updated');
      assert.equal((await deliverKit(db, kit.allocId, { deliveryRef, atMs: now + DAY_MS })).status, 'already');
      const results = await Promise.all([reportKitSubmission(db, kit.allocId, { itemRef: 'item-2', atMs: now }), reportKitSubmission(db, kit.allocId, { itemRef: 'item-2', atMs: now })]);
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
    const y = (await resolveEmployer(db, { nameKey: null, websiteDomains: [domain], applyDomain: null })).employerId!;
    for (const empId of [x1, x2]) for (let i = 0; i < 2; i++) await send((await offer(await vacancy({ employerId: empId }))).allocId, now + i);
    const later = await offer(await vacancy({ employerId: x2 }), undefined, now + 10); await approve(later.allocId, now + 10);
    const testMerge = await offer(await vacancy({ employerId: x1 }), await customer(true));
    for (const name of [name1, name2]) {
      await upsertPosting(db, normalizePosting({ source: 'jsearch', sourceJobId: id(), observedAtMs: now + 20,
        title: 'Civil Engineer', employerName: name, employerWebsite: `https://${domain}`, publisher: null,
        locationText: 'Cairo', description: `Civil engineer. Send CV to jobs@${domain}`, ageLabel: 'today', postedAtMs: null,
        applyOptions: [{ publisher: null, url: `https://${domain}/jobs` }], applyLink: null }), { nowMs: now + 20, mx: { [domain]: 'ok' } });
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
    await markDigestDelivered(db, [unapproved.allocId, kitTimeout.allocId], { atMs: now });
    await markDigestDelivered(db, [unapproved.allocId], { atMs: now + 1 });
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
  } finally {
    await db.doc('sanad_config/alloc').set(oldConfig.exists ? oldConfig.data()! : DEFAULT_ALLOC_CONFIG);
    await deleteApp(app);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
