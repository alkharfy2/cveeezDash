import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { DEFAULT_ALLOC_CONFIG, cairoAt, type AllocConfig } from '../sanad/alloc/config';
import { runAllocation } from '../sanad/alloc/run';
import { loadAllocationSnapshot } from '../sanad/alloc/snapshot';
import { ALLOC_COL, type Allocation } from '../sanad/alloc/types';
import { DEFAULT_MATCH_POLICY } from '../sanad/match/policy';
import { emptySubscription } from '../sanad/plans/subscription';
import { initialFunnelState } from '../sanad/funnel/engine';
import { releaseAllocation, reserveAllocation, resolveReview } from '../sanad/alloc/ledger';
import { OAUTH } from '../sanad/gmail/oauth';

const nowMs = cairoAt('2026-11-23', '10:00'), DAY = 86_400_000;
const options = { nowMs, by: 'synthetic-staff', trigger: 'admin' as const, budgetMs: 45_000 };
let seq = 0;
const id = () => `synthetic-${++seq}`;
async function customer(db: Firestore, opts: { test?: boolean; consent?: boolean; stage?: string } = {}) {
  const convId = id(), start = nowMs - DAY;
  await db.doc(`sanad_subscriptions/${convId}`).set({
    ...emptySubscription({ convId, transport: 'sim', gatewayConversationId: null, session: null,
      sim: { staffUid: 'synthetic-staff', label: convId }, test: opts.test === true }, start),
    status: 'active', track: 'accounting', endsAtMs: nowMs + 30 * DAY, startedAtMs: start,
  });
  await db.doc(`sanad_conversations/${convId}`).set({ subjectId: convId, transport: 'sim', sim: { label: convId }, state: {
    ...initialFunnelState({ nowMs: start }), stage: opts.stage ?? 'active', owner: 'sanad', profileConfirmedAtMs: start, master: { status: 'approved', hash: 'synthetic-master-hash', version: 1, failures: 0, editRounds: 0 },
    profile: { track: 'accounting', roleIds: ['acc_general'], years: 4, cityText: 'القاهرة', governorate: 'cairo', metro: 'greater_cairo',
      gender: 'male', militaryStatus: 'completed', nationality: 'EG', certificates: [], skills: ['excel'],
      currentEmployer: null, summaryAr: 'عميل تجريبي', facts: [] },
    applyConsent: { decision: opts.consent === false ? 'refused' : 'granted', atMs: start, version: 'test', inboundId: id(), reply: '1' },
  } });
  // Existing scenarios exercise email allocation for a connected, consented customer.
  await db.doc(`${OAUTH.tokens}/${convId}`).set({ status: 'connected' });
  return convId;
}
async function vacancy(db: Firestore, opts: { kit?: boolean; conflict?: boolean; employerId?: string; confidential?: boolean } = {}) {
  const vacancyId = id(), employerId = opts.employerId ?? id(), sourcePostingId = id(), kitId = id(), otherId = id();
  const email = { disposition: 'email_auto', channel: 'email' }, kit = { disposition: 'kit', channel: 'site' };
  const members = { [sourcePostingId]: email, ...(opts.kit ? { [kitId]: kit } : {}), ...(opts.conflict ? { [otherId]: email } : {}) };
  await db.doc(`sanad_employers/${employerId}`).set({ provisional: false });
  await db.doc(`sanad_vacancies/${vacancyId}`).set({ title: 'محاسب تجريبي', employerId, roleId: 'acc_general', track: 'accounting',
    employerNameKeys: opts.confidential ? [] : [`synthetic employer ${employerId}`], confidential: opts.confidential === true,
    governorate: 'cairo', metro: 'greater_cairo', nonEgypt: false, placeConflict: false, seniority: 'mid_3_5',
    eligible: true, eligibleEmail: true, eligibleKit: opts.kit === true, ambiguousIdentity: false,
    lastSeenMs: nowMs, earliestMs: nowMs - 3_600_000, skills: ['excel'], members,
    requirements: { version: 'req-v1', source: 'code', gender: null, militaryRequired: false, nationalities: null,
      minYears: 1, maxYears: 5, certificates: [], preferredCertificates: [], residency: null, other: [], conflicts: [] },
  });
  await db.doc(`sanad_postings/${sourcePostingId}`).set({ ...email, vacancyId, applyEmail: 'hr@example.test', lastSeenMs: nowMs, updatedAtMs: nowMs });
  if (opts.kit) await db.doc(`sanad_postings/${kitId}`).set({ ...kit, vacancyId, applyUrl: 'https://example.test/apply', lastSeenMs: nowMs, updatedAtMs: nowMs });
  if (opts.conflict) await db.doc(`sanad_postings/${otherId}`).set({ ...email, vacancyId, applyEmail: 'other@example.test', lastSeenMs: nowMs, updatedAtMs: nowMs });
  return { vacancyId, employerId, sourcePostingId, kitId };
}
const allocationCounts = async (db: Firestore) => Promise.all([...Object.values(ALLOC_COL), 'sanad_alloc_runs']
  .map(async col => [col, (await db.collection(col).count().get()).data().count]));
async function scenario(label: string, test: (db: Firestore) => Promise<void>, over: Partial<AllocConfig> = {}) {
  // Every case has its own emulator-only project, independent of the orchestrator's concurrent suites.
  const projectId = `demo-alloc-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId), db = getFirestore(app);
  try {
    await db.doc('sanad_config/alloc').set({ ...DEFAULT_ALLOC_CONFIG, enabled: true, ...over });
    await test(db);
    console.log(`✓ ${label}`);
  } finally { await deleteApp(app); }
}
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped allocation runner emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  await scenario('email allocation requires the current subject and no pending disconnect', async db => {
    const convId = await customer(db);
    const allowed = async () => (await loadAllocationSnapshot(db, { nowMs, config: DEFAULT_ALLOC_CONFIG,
      policy: DEFAULT_MATCH_POLICY })).profiles[0].emailAllowed;
    assert(await allowed());
    await db.doc(OAUTH.tokens + '/' + convId).update({ subjectId: 'old' });
    assert.equal(await allowed(), false);
    await db.doc(OAUTH.tokens + '/' + convId).update({ subjectId: convId });
    await db.doc('sanad_conversations/' + convId).update({ gmailDisconnectPending: true });
    assert.equal(await allowed(), false);
  });
  await scenario('D6 legacy active without an approved master is excluded', async db => {
    const convId = await customer(db); await vacancy(db);
    for (const master of [null, { status: 'awaiting', hash: 'new-hash', version: 2, failures: 0, editRounds: 0 }]) {
      await db.doc(`sanad_conversations/${convId}`).update({ 'state.master': master });
      const snapshot = await loadAllocationSnapshot(db, { nowMs, config: { ...DEFAULT_ALLOC_CONFIG, enabled: true }, policy: DEFAULT_MATCH_POLICY });
      assert.equal(snapshot.profiles.length, 0, 'D6-approved-master-required');
    }
  });
  await scenario('#180: a subscriber whose chat a colleague holds is planned like anybody else', async db => {
    const convId = await customer(db); await vacancy(db);
    const planned = async () => (await loadAllocationSnapshot(db, { nowMs, config: { ...DEFAULT_ALLOC_CONFIG, enabled: true }, policy: DEFAULT_MATCH_POLICY })).profiles.length;
    await db.doc(`sanad_conversations/${convId}`).update({ 'state.owner': 'human' }); assert.equal(await planned(), 1);
    await db.doc(`sanad_conversations/${convId}`).update({ 'state.stoppedAtMs': nowMs }); assert.equal(await planned(), 0);
  });
  await scenario('preview is read-only even while disabled; run refuses disabled config', async db => {
    await customer(db); await vacancy(db);
    const before = await allocationCounts(db);
    const preview = await runAllocation(db, { ...options, mode: 'plan' });
    assert.equal(preview.assignments?.length, 1); assert.equal(preview.summary?.candidatePairs, 1);
    assert.deepEqual(await allocationCounts(db), before, 'every sanad_alloc* collection is unchanged');
    assert.equal((await runAllocation(db, { ...options, mode: 'run' })).status, 'alloc_disabled');
    assert.deepEqual(await allocationCounts(db), before);
  }, { enabled: false });
  await scenario('run reserves exactly the plan; cron is done today; admin fills only new gaps', async db => {
    const first = await customer(db), job = await vacancy(db);
    const plan = await runAllocation(db, { ...options, mode: 'plan' });
    const run = await runAllocation(db, { ...options, mode: 'run' });
    assert.equal(run.status, 'complete'); assert.equal(run.summary?.reserved, plan.assignments?.length);
    const rows = (await db.collection(ALLOC_COL.allocations).get()).docs.map(d => d.data() as Allocation);
    assert.deepEqual(rows.map(a => [a.convId, a.vacancyId, a.channel, a.score]), plan.assignments!.map(a => [a.convId, a.vacancyId, a.channel, a.score]));
    assert.equal(rows[0].runId, '2026-11-23#1');
    assert.equal((await runAllocation(db, { ...options, mode: 'run', trigger: 'cron' })).status, 'done_today');
    const second = await customer(db);
    const rerun = await runAllocation(db, { ...options, mode: 'run' });
    assert.equal(rerun.summary?.reserved, 1); assert.equal(rerun.assignments?.[0].convId, second);
    assert.equal((await db.collection(ALLOC_COL.allocations).get()).size, 2);
    assert.equal((await db.doc(`sanad_alloc_customer_day/live__${first}__2026-11-23`).get()).data()?.reservations, 1);
    const day = (await db.doc('sanad_alloc_runs/2026-11-23').get()).data()!;
    assert.equal(day.fence, 2); assert.equal(day.runs, 2); assert.equal(day.state, 'complete');
    assert.equal(day.summary.reserved, 1); assert.equal(day.summary.reads, rerun.summary?.reads);
    assert.equal(Object.keys((await db.doc(`sanad_alloc_vacancy/live__${job.vacancyId}`).get()).data()!.holders).length, 2);
  });
  await scenario('concurrent daily runs share one fenced lease', async db => {
    for (let i = 0; i < 4; i++) await customer(db);
    await vacancy(db);
    const runs = await Promise.all([runAllocation(db, { ...options, mode: 'run' }), runAllocation(db, { ...options, mode: 'run' })]);
    assert(runs.some(r => r.status === 'busy') || runs.every(r => r.summary && r.summary.reserved <= 3));
    assert.equal((await db.collection(ALLOC_COL.allocations).count().get()).data().count, 3);
    const reservations = await db.collection(ALLOC_COL.customerDay).get();
    assert.equal(reservations.docs.reduce((sum, d) => sum + d.data().reservations, 0), 3);
  });
  await scenario('conflicting contacts use only a kit, otherwise skip', async db => {
    await customer(db);
    const kit = await vacancy(db, { kit: true, conflict: true });
    await vacancy(db, { conflict: true });
    const run = await runAllocation(db, { ...options, mode: 'run' });
    assert.equal(run.summary?.reserved, 1); assert.equal(run.assignments?.[0].channel, 'kit');
    assert.equal(run.assignments?.[0].sourcePostingId, kit.kitId);
  });
  await scenario('reserve rechecks a vacancy becoming ambiguous without blocking other reservations', async db => {
    await customer(db); await vacancy(db); await vacancy(db);
    const plan = await runAllocation(db, { ...options, mode: 'plan' });
    assert.equal(plan.assignments?.length, 2);
    const victim = plan.assignments![0].vacancyId, original = db.runTransaction;
    let transactions = 0;
    db.runTransaction = (async (...args: Parameters<Firestore['runTransaction']>) => {
      if (++transactions === 2) await db.doc(`sanad_vacancies/${victim}`).update({ ambiguousIdentity: true });
      return Reflect.apply(original, db, args);
    }) as Firestore['runTransaction'];
    try {
      const run = await runAllocation(db, { ...options, mode: 'run' });
      assert.equal(run.summary?.reserved, 1); assert.equal(run.summary?.refused.ambiguous_identity, 1);
      assert(Object.values(run.summary?.refusedByCustomer ?? {}).some(counts => counts.ambiguous_identity === 1));
      assert.equal(run.status, 'complete');
    } finally { db.runTransaction = original; }
  });
  await scenario('snapshot separates test caps, respects consent and validates member contacts', async db => {
    await customer(db); const test = await customer(db, { test: true, consent: false });
    await customer(db, { stage: 'stopped' });
    const v = await vacancy(db, { kit: true, confidential: true });
    const latest = id();
    await db.doc(`sanad_vacancies/${v.vacancyId}`).update({ [`members.${latest}`]: { disposition: 'email_needs_approval', channel: 'email' } });
    await db.doc(`sanad_postings/${latest}`).set({ vacancyId: v.vacancyId, disposition: 'email_needs_approval', channel: 'email',
      applyEmail: ' HR@EXAMPLE.TEST ', lastSeenMs: nowMs + 1 });
    const snapshot = await loadAllocationSnapshot(db, { nowMs, config: { ...DEFAULT_ALLOC_CONFIG, enabled: true }, policy: DEFAULT_MATCH_POLICY });
    assert.equal(snapshot.profiles.length, 2); assert.equal(snapshot.jobs.length, 1);
    assert.equal(snapshot.jobs[0].email?.sourcePostingId, latest); assert.equal(snapshot.jobs[0].email?.inbox, 'hr@example.test');
    assert.equal(snapshot.jobs[0].needsApproval, true); assert(snapshot.reads > 0);
    const run = await runAllocation(db, { ...options, mode: 'run' });
    assert.equal(run.summary?.reserved, 2);
    assert.equal(run.assignments?.find(a => a.convId === test)?.channel, 'kit');
    assert(run.assignments?.every(a => a.employerName === null));
  });
  await scenario('the job they chose in the guided chat and already have the way to apply for is not given again (#171)', async db => {
    const convId = await customer(db), other = await customer(db), chosen = await vacancy(db), next = await vacancy(db), conversation = db.doc(`sanad_conversations/${convId}`);
    const plan = async () => (await loadAllocationSnapshot(db, { nowMs, config: { ...DEFAULT_ALLOC_CONFIG, enabled: true }, policy: DEFAULT_MATCH_POLICY })).jobs.find(j => j.job.vacancyId === chosen.vacancyId)!.heldBy.live;
    await conversation.update({ 'state.style': 'guided', 'state.guided': { step: 'done', chosen: { vacancyId: chosen.vacancyId, track: 'accounting', roleId: 'acc_general', ad: {}, titleAr: 'محاسب', employerAr: null, placeAr: null } } });
    assert.deepEqual(await plan(), [], 'chosen, and the way to apply never went out: the list may bring it');
    await conversation.update({ 'state.guided.routeSent': true }); assert.deepEqual(await plan(), [convId]);
    const given = (await runAllocation(db, { ...options, mode: 'run' })).assignments!.map(a => [a.convId, a.vacancyId].join()).sort();
    assert.deepEqual(given, [[convId, next.vacancyId], [other, chosen.vacancyId], [other, next.vacancyId]].map(pair => pair.join()).sort());
  });
  await scenario('exhausted budget leaves a partial run that cron may resume', async db => {
    await customer(db); await vacancy(db);
    const partial = await runAllocation(db, { ...options, mode: 'run', budgetMs: 0 });
    assert.equal(partial.status, 'partial'); assert.equal(partial.summary?.reserved, 0);
    assert.equal((await db.doc('sanad_alloc_runs/2026-11-23').get()).data()?.state, 'partial');
    assert.equal((await runAllocation(db, { ...options, mode: 'run', trigger: 'cron' })).summary?.reserved, 1);
  });
  await scenario('a replaced fence stops on the first refused reservation without writing any allocation', async db => {
    await customer(db); await customer(db); await vacancy(db);
    const original = db.runTransaction;
    let transactions = 0;
    db.runTransaction = (async (...args: Parameters<Firestore['runTransaction']>) => {
      if (++transactions === 2) await db.doc('sanad_alloc_runs/2026-11-23').update({ fence: 99, owner: 'new-owner', leaseUntilMs: nowMs + 300_000 });
      return Reflect.apply(original, db, args);
    }) as Firestore['runTransaction'];
    try {
      const result = await runAllocation(db, { ...options, mode: 'run' });
      assert.equal(result.status, 'lost_lease');
      assert.equal(result.summary?.reserved, 0); assert.equal(result.summary?.refused.lost_lease, 1);
      assert.equal(transactions, 2, 'claim and first reservation only; no later reservation or finish');
      assert.equal((await db.collection(ALLOC_COL.allocations).get()).size, 0);
      const doc = (await db.doc('sanad_alloc_runs/2026-11-23').get()).data()!;
      assert.equal(doc.fence, 99); assert.equal(doc.state, 'leased'); assert.equal(doc.summary, null);
    } finally { db.runTransaction = original; }
  });
  await scenario('admin release extension only permits authorised allocations already in review', async db => {
    const convId = await customer(db), v = await vacancy(db);
    const reserve = await reserveAllocation(db, { convId, vacancyId: v.vacancyId, sourcePostingId: v.sourcePostingId,
      channel: 'email', score: 100, tieBreak: 'synthetic', policyVersion: 'match-v1', runId: null, nowMs });
    assert(reserve.status === 'reserved');
    const ref = db.doc(`${ALLOC_COL.allocations}/${reserve.allocId}`);
    await ref.update({ state: 'authorised', needsReview: false });
    assert.deepEqual(await resolveReview(db, reserve.allocId, { verdict: 'not_sent', by: 'admin', nowMs }), { status: 'refused', reason: 'not_in_review' });
    await ref.update({ needsReview: true });
    assert.deepEqual(await releaseAllocation(db, reserve.allocId, { reason: 'admin', by: 'admin', atMs: nowMs }), { status: 'refused', reason: 'in_flight_use_review' });
    assert.equal((await resolveReview(db, reserve.allocId, { verdict: 'not_sent', by: 'admin', nowMs })).status, 'updated');
    assert.equal((await ref.get()).data()?.releaseReason, 'send_failed');
  });
}
main().catch(error => { console.error(error); process.exitCode = 1; });
