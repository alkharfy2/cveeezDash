import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { cairoAt } from '../sanad/alloc/config';
import { dayKey } from '../gateway/gateway-autosend';
import { metricsView } from '../sanad/metrics/view';

const DAY = 86_400_000, nowMs = cairoAt('2026-11-26', '20:00'), SESSION = 'gw_cveeez_9b887060';
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped metrics emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  const projectId = `demo-metrics-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId);
  try {
    const db = getFirestore(app);
    const period = (startMs: number, endMs: number, kind = 'new', interview = false) => ({ activationId: 'a', planId: 'p', priceEgp: 990, startMs, endMs, kind, by: 'staff',
      guarantee: { type: 'email_sends', target: 30, count: 0, approvedSends: 0, interviewReported: interview } });
    const sub = (id: string, periods: ReturnType<typeof period>[], status = 'active', test = false) => db.doc(`sanad_subscriptions/${id}`).set({
      convId: id, status, test, periods, startedAtMs: periods[0].startMs, endsAtMs: periods.at(-1)!.endMs, expiredAtMs: null });
    // c1: 40 days in, interview reported, renewed. c2: 35 days in, nothing reported, not renewed. c3: new (3 days). t1: staff test.
    await sub('c1', [period(nowMs - 40 * DAY, nowMs - 10 * DAY, 'new', true), period(nowMs - 10 * DAY, nowMs + 20 * DAY, 'renewal')]);
    await sub('c2', [period(nowMs - 35 * DAY, nowMs - 5 * DAY)], 'expired');
    await sub('c3', [period(nowMs - 3 * DAY, nowMs + 27 * DAY)]);
    await sub('t1', [period(nowMs - 3 * DAY, nowMs + 27 * DAY)], 'active', true);
    // Today's digest: c1 and c3 active → 2 email + 3 kit = 2.5 per subscriber (below 3).
    let n = 0;
    const alloc = (convId: string, patch: Record<string, unknown>) => db.doc(`sanad_allocations/a${++n}`).set({ convId, scope: 'live', ...patch });
    for (const [convId, channel] of [['c1', 'email'], ['c3', 'email'], ['c1', 'kit'], ['c3', 'kit'], ['c3', 'kit']] as const) {
      await alloc(convId, { digestYmd: '2026-11-26', channel, state: 'reserved' });
    }
    await alloc('t1', { digestYmd: '2026-11-26', channel: 'email', state: 'reserved', scope: 'test' });
    // c1's cohort: 25 email sends inside day 14, 2 replied in time, 1 replied after the cutoff.
    const c1Start = nowMs - 40 * DAY;
    for (let i = 0; i < 25; i++) {
      const consumedAtMs = c1Start + (i % 13 + 1) * DAY;
      const outcomes = i < 2 ? { called: consumedAtMs + DAY } : i === 2 ? { interview: c1Start + 20 * DAY } : {};
      await alloc('c1', { digestYmd: '2026-10-20', channel: 'email', state: 'consumed', consumedAtMs, outcomes });
    }
    await db.doc(`sanad_budget/llm_2026-11-01`).set({ spent: 2_000_000, reserved: 400_000, freeUsed: 500_000, total: 30_000_000, freePool: 10_000_000 });
    await db.doc(`gateway_autosend_limits/${SESSION}_${dayKey(new Date(nowMs))}`).set({ count: 12, sanad_proactiveCount: 4, sanad_replyCount: 9, ai_replyCount: 8 });
    await db.doc('sanad_tailored/r1').set({ status: 'needs_review', createdAtMs: nowMs - 5 * 3_600_000 });
    await db.doc('sanad_customer_kills/c3').set({ killed: true });

    await db.doc('sanad_conversations/c3').set({ transport: 'gateway' });
    await db.doc('sanad_conversations/simulator').set({ transport: 'sim' });
    await db.doc('sanad_conversations/synthetic').set({ transport: 'gateway', state: { synthetic: true } });
    // Events carry transport today; legacy rows use their conversation. Staff gateway tests use subscription.test.
    for (const [id, marker, gap] of [
      ['c1', { transport: 'gateway' }, 1000], ['c3', {}, 1000],
      ['simulator', { transport: 'sim' }, 10_000], ['t1', { transport: 'gateway' }, 10_000],
      ['synthetic', { transport: 'gateway' }, 10_000], ['event_test', { transport: 'gateway', test: true }, 10_000],
      ['unknown', {}, 50_000],
    ] as const) {
      for (const [name, offset] of [['started', 0], ['consent_granted', 0], ['cv_received', gap]] as const) {
        await db.doc(`sanad_funnel_events/${id}_${name}`).set({ convId: id, name, atMs: nowMs - 60_000 + offset, ...marker });
      }
    }

    // Before today's allocation run completes, today is left out (it would read as a day with no jobs).
    const early = await metricsView(db, nowMs);
    assert.equal(early.o1.days[0].ymd, '2026-11-25');
    await db.doc('sanad_alloc_runs/2026-11-26').set({ state: 'complete' });
    const m = await metricsView(db, nowMs);
    assert.equal(m.subscribers.active, 2); assert.equal(m.subscribers.total, 3, 'the staff test subscriber is out of the live view');
    const today = m.o1.days[0];
    assert.equal(today.ymd, '2026-11-26'); assert.equal(today.subscribers, 2); assert.equal(today.email, 2); assert.equal(today.kit, 3);
    assert.equal(today.perSubscriber, 2.5);
    assert.equal(m.o1.days.length, 5); assert(m.o1.days.every(d => !['2026-11-27', '2026-11-28'].includes(d.ymd)), 'weekends are not working days');
    assert.deepEqual([m.o2.denominator, m.o2.interviewReported, m.o2.unknown], [2, 1, 1]); assert.equal(m.o2.rate, 0.5);
    assert.deepEqual([m.o3.denominator, m.o3.renewed], [2, 1]);
    const cohort = m.o4.cohorts.find(c => c.sends > 0)!;
    assert.equal(cohort.sends, 25); assert.equal(cohort.replied, 2, 'a reply after the day-14 cutoff does not count');
    assert.equal(cohort.rate, 0.08); assert.equal(cohort.belowTarget, false); assert.equal(cohort.ownerReview, false);
    assert.equal(m.o6.llmUsdPerSubscriber, 1); assert.equal(m.o6.moderatorMinutes, null, 'unknown, shown apart');
    const llm = m.spend.find(s => s.api === 'llm')!; assert.equal(llm.share, 0.08); assert.equal(llm.alert, null);
    assert.equal(m.number.count, 12); assert.equal(m.number.kinds.sanad_reply, 9); assert.equal(m.number.kinds.ai_reply, 8);
    assert.equal(m.ops.reviewWaiting, 1); assert.equal(m.ops.oldestReviewMs, nowMs - 5 * 3_600_000); assert.equal(m.ops.killedCustomers, 1);
    // Five working days in a row under 3 per subscriber (the earlier days had nothing): the brief's supply criterion.
    assert.equal(m.killCriteria.supplyBelowSeats, true);
    assert.equal(m.killCriteria.earlySignalBelow4pct, false);
    // One day at 3 per subscriber breaks the run.
    await alloc('c1', { digestYmd: '2026-11-26', channel: 'kit', state: 'reserved' });
    const after = await metricsView(db, nowMs);
    assert.equal(after.o1.days[0].perSubscriber, 3); assert.equal(after.killCriteria.supplyBelowSeats, false);
    const test = await metricsView(db, nowMs, { scope: 'test' });
    assert.equal(test.subscribers.active, 1); assert.equal(test.o1.days[0].email, 1);
    assert.equal(test.o6.llmUsdPerSubscriber, null, 'per-subscriber cost is a live figure');
    assert.equal(m.o7.counts.started, 2); assert.equal(m.o7.counts.cv_received, 2);
    assert.equal(m.o7.mediansMs.consentToCv, 1000);
    assert.equal(test.o7.counts.started, 4); assert.equal(test.o7.counts.cv_received, 4);
    assert.equal(test.o7.mediansMs.consentToCv, 10_000);
    console.log('✓ funnel metrics isolate live customers from simulator and marked test conversations');
    console.log('✓ metrics: O1 per working day, O2/O3 unknowns apart, O4 day-14 cutoff, spend, 99 counter, kill criteria');
  } finally { await deleteApp(app); }
}
main().catch(error => { console.error(error); console.error('Metrics emulator suite failed'); process.exitCode = 1; });
