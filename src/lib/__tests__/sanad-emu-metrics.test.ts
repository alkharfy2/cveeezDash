import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mock } from 'node:test';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { cairoAt } from '../sanad/alloc/config';
import { readChatConfig, saveChatConfig } from '../sanad/funnel/chat-config';
import { ensureConversation } from '../sanad/funnel/store';
import { dayKey } from '../gateway/gateway-autosend';
import { CHAT_COMPARE_SINCE_MS, loadChatCompare, loadModelCompare, metricsView, MODEL_COMPARE_SINCE_MS } from '../sanad/metrics/view';

const DAY = 86_400_000, nowMs = cairoAt('2026-11-26', '20:00'), SESSION = 'gw_cveeez_9b887060';
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped metrics emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  const projectId = `demo-metrics-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId);
  let cacheClock = Date.now();
  mock.method(Date, 'now', () => cacheClock);
  const expireCache = () => { cacheClock += 30_001; };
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
    // c4: staff ended it 10 days ago; its contractual period runs on, but it is no longer served (S4#16).
    await db.doc('sanad_subscriptions/c4').set({ convId: 'c4', status: 'ended', test: false, startedAtMs: nowMs - 20 * DAY,
      periods: [{ ...period(nowMs - 20 * DAY, nowMs + 10 * DAY), endedAtMs: nowMs - 10 * DAY }], endsAtMs: nowMs - 10 * DAY, expiredAtMs: nowMs - 10 * DAY });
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
    await db.doc(`sanad_budget/llm_2026-11-01`).set({ spent: 2_000_000, reserved: 400_000, freeUsed: 500_000, total: 30_000_000, freePool: 10_000_000,
      tasks: { 'sanad.cv-extract': { calls: 3, spent: 400_000 }, 'sanad.sales-answer': { calls: 9, spent: 1_600_000 } } });
    for (const [id, name, meta, age, marker] of [['a1', 'ai_answered', { kind: 'answer', by: 'anthropic' }, 1, {}], ['a2', 'ai_answered', { kind: 'refund', by: 'gemini-paid' }, 2, {}],
      ['a3', 'ai_rejected', { reason: 'competitor', by: 'gemini-paid' }, 3, {}], ['a4', 'ai_rejected', { reason: 'price' }, 8, {}], ['a5', 'ai_answered', { kind: 'answer' }, 1, { test: true }]] as const)
      await db.doc(`sanad_funnel_events/${id}`).set({ convId: 'c1', name, meta, atMs: nowMs - age * DAY, transport: 'gateway', ...marker });
    await db.doc(`gateway_autosend_limits/${SESSION}_${dayKey(new Date(nowMs))}`).set({ count: 12, sanad_proactiveCount: 4, sanad_replyCount: 9, ai_replyCount: 8 });
    for (const [id, state, age] of [['r1', 'reserved', 5], ['dead', 'released', 346], ['replaced', 'reserved', 10],
      ['revoked', 'reserved', 11], ['synthetic-post', 'reserved', 12], ['synthetic-vacancy', 'reserved', 13]] as const) {
      await db.doc(`sanad_tailored/${id}`).set({ status: 'needs_review', createdAtMs: nowMs - age * 3_600_000,
        allocId: `review-${id}`, subjectId: `review-${id}`, convId: 'c1', postingId: `review-${id}`, vacancyId: `review-${id}` });
      await db.doc(`sanad_allocations/review-${id}`).set({ state, applicationId: id === 'replaced' ? 'other-app' : id });
    }
    await db.doc('sanad_file_subjects/review-revoked').set({ revoked: true });
    await db.doc('sanad_postings/review-synthetic-post').set({ synthetic: true });
    await db.doc('sanad_vacancies/review-synthetic-vacancy').set({ synthetic: true });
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
    const [early, concurrent] = await Promise.all([metricsView(db, nowMs), metricsView(db, nowMs)]);
    assert.strictEqual(concurrent, early, 'concurrent requests share one metrics load');
    assert.equal(early.o1.days[0].ymd, '2026-11-25');
    await db.doc('sanad_alloc_runs/2026-11-26').set({ state: 'complete' });
    assert.strictEqual(await metricsView(db, nowMs + 1), early, 'repeated requests reuse cached results and asOfMs');
    assert.equal(early.asOfMs, nowMs);
    expireCache();
    const m = await metricsView(db, nowMs);
    assert.notStrictEqual(m, early, 'expiry refreshes the metrics');
    assert.equal(m.subscribers.active, 2); assert.equal(m.subscribers.total, 4, 'the staff test subscriber is out of the live view');
    const today = m.o1.days[0];
    assert.equal(today.ymd, '2026-11-26'); assert.equal(today.subscribers, 2, 'a staff-ended subscription stops counting when it ended'); assert.equal(today.email, 2); assert.equal(today.kit, 3);
    assert.equal(today.perSubscriber, 2.5);
    assert.equal(m.o1.days.length, 5); assert(m.o1.days.every(d => !['2026-11-27', '2026-11-28'].includes(d.ymd)), 'weekends are not working days');
    assert.deepEqual([m.o2.denominator, m.o2.interviewReported, m.o2.unknown], [2, 1, 1]); assert.equal(m.o2.rate, 0.5);
    assert.deepEqual([m.o3.denominator, m.o3.renewed], [2, 1]);
    const cohort = m.o4.cohorts.find(c => c.sends > 0)!;
    assert.equal(cohort.sends, 25); assert.equal(cohort.replied, 2, 'a reply after the day-14 cutoff does not count');
    assert.equal(cohort.rate, 0.08); assert.equal(cohort.belowTarget, false); assert.equal(cohort.ownerReview, false);
    assert.equal(m.o6.llmUsdPerSubscriber, 1); assert.equal(m.o6.moderatorMinutes, null, 'unknown, shown apart');
    const llm = m.spend.find(s => s.api === 'llm')!; assert.equal(llm.share, 0.08); assert.equal(llm.alert, null);
    assert.deepEqual(llm.tasks.map(t => [t.task, t.calls]), [['sanad.sales-answer', 9], ['sanad.cv-extract', 3]], 'the dearest task first');
    assert.deepEqual(m.aiAnswers, { answered: 1, understood: 1, rejected: 1, reasons: [['competitor', 1]], providers: [['gemini-paid', 2], ['anthropic', 1]], truncated: false }, 'seven days, no tests');
    assert.equal(m.number.count, 12); assert.equal(m.number.kinds.sanad_reply, 9); assert.equal(m.number.kinds.ai_reply, 8);
    assert.equal(m.ops.reviewWaiting, 1); assert.equal(m.ops.oldestReviewMs, nowMs - 5 * 3_600_000); assert.equal(m.ops.killedCustomers, 1);
    // Five working days in a row under 3 per subscriber (the earlier days had nothing): the brief's supply criterion.
    assert.equal(m.killCriteria.supplyBelowSeats, true);
    assert.equal(m.killCriteria.earlySignalBelow4pct, false);
    // One day at 3 per subscriber breaks the run.
    await alloc('c1', { digestYmd: '2026-11-26', channel: 'kit', state: 'reserved' });
    expireCache();
    const after = await metricsView(db, nowMs);
    assert.equal(after.o1.days[0].perSubscriber, 3); assert.equal(after.killCriteria.supplyBelowSeats, false);
    const test = await metricsView(db, nowMs, { scope: 'test' });
    assert.equal(test.subscribers.active, 1); assert.equal(test.o1.days[0].email, 1);
    assert.equal(test.o6.llmUsdPerSubscriber, null, 'per-subscriber cost is a live figure');
    assert.equal(m.o7.counts.started, 2); assert.equal(m.o7.counts.cv_received, 2);
    assert.equal(m.o7.mediansMs.consentToCv, 1000);
    assert.equal(test.o7.counts.started, 4); assert.equal(test.o7.counts.cv_received, 4);
    assert.equal(test.o7.mediansMs.consentToCv, 10_000);
    assert.strictEqual(await metricsView(db, nowMs), after, 'loading test scope does not replace the live cache');
    const otherSession = await metricsView(db, nowMs, { session: 'other-session' });
    assert.equal(otherSession.number.count, 0, 'number sessions have separate cache entries');
    assert.equal(after.number.count, 12);
    console.log('✓ repeated/concurrent metrics reuse results; expiry, live/test and session isolation');

    // Seed capped inputs in batches so this remains an emulator-only suite.
    const seed = async (collection: string, prefix: string, total: number, data: (i: number) => Record<string, unknown>) => {
      for (let offset = 0; offset < total; offset += 400) {
        const batch = db.batch();
        for (let i = offset; i < Math.min(offset + 400, total); i++) batch.set(db.collection(collection).doc(`${prefix}${i}`), data(i));
        await batch.commit();
      }
    };
    await seed('sanad_allocations', 'history_', 476, () => ({ convId: 'c1', scope: 'live', channel: 'email',
      state: 'consumed', consumedAtMs: c1Start + DAY }));
    expireCache();
    const history501 = await metricsView(db, nowMs);
    assert.equal(history501.o4.cohorts.find(c => c.sends > 0)!.sends, 501, 'a customer history is no longer cut off at 500');
    assert.equal(history501.o4.truncated, false);
    await seed('sanad_allocations', 'overflow_history_', 9500, () => ({ convId: 'c1', scope: 'live', channel: 'email',
      state: 'consumed', consumedAtMs: c1Start + DAY }));
    expireCache();
    const historyOverflow = await metricsView(db, nowMs);
    assert.equal(historyOverflow.o4.truncated, true, '10,001 consumed rows flag the bounded collection sample');
    assert.equal(historyOverflow.o4.cohorts.find(c => c.sends > 0)!.sends, 10_000, 'the sentinel is excluded');
    assert.equal(historyOverflow.killCriteria.earlySignalBelow4pct, null, 'an incomplete history cannot decide a kill criterion');
    assert(historyOverflow.o4.cohorts.every(c => c.belowTarget === null && !c.ownerReview));

    // Seven daily rows already exist (including a test row): hit the exact cap before overflowing.
    await seed('sanad_allocations', 'daily_', 1993, () => ({ convId: 'c1', digestYmd: '2026-11-26', scope: 'live', channel: 'kit' }));
    expireCache();
    assert.equal((await metricsView(db, nowMs)).o1.truncated, false, 'exactly 2,000 daily rows are complete');
    await seed('sanad_allocations', 'daily_overflow_', 1, () => ({ convId: 'c1', digestYmd: '2026-11-26', scope: 'live', channel: 'kit' }));
    expireCache();
    const dailyOverflow = await metricsView(db, nowMs);
    assert.equal(dailyOverflow.o1.truncated, true, '2,001 daily rows flag supply metrics');
    assert.equal(dailyOverflow.o1.days[0].truncated, true);
    assert.equal(dailyOverflow.killCriteria.supplyBelowSeats, null);

    // 21 existing events + 4,980 simulator events: truncation survives live scope filtering.
    await seed('sanad_funnel_events', 'overflow_', 4980, () => ({ convId: 'simulator', name: 'started',
      atMs: nowMs - 1000, transport: 'sim' }));
    await seed('sanad_tailored', 'review_', 200, i => ({ status: 'needs_review', createdAtMs: nowMs - i }));
    expireCache();
    const funnelOverflow = await metricsView(db, nowMs);
    assert.equal(funnelOverflow.o7.truncated, true, '5,001 events remain partial after scope filtering');
    assert(funnelOverflow.o7.counts.started < 5000);
    assert.equal(funnelOverflow.ops.truncated, true, '201 review rows flag the oldest-row sample');

    // Five existing subscriptions + 995 = exactly the cap; one more must flag every dependent section.
    await seed('sanad_subscriptions', 'limit_', 995, i => ({ convId: `limit_${i}`, status: 'active', test: true,
      periods: [period(nowMs - DAY, nowMs + DAY)], endsAtMs: nowMs + DAY }));
    expireCache();
    assert.equal((await metricsView(db, nowMs)).subscribers.truncated, false);
    await sub('subscription_overflow', [period(nowMs - DAY, nowMs + DAY)], 'active', true);
    expireCache();
    const subsOverflow = await metricsView(db, nowMs);
    for (const section of [subsOverflow.subscribers, subsOverflow.o1, subsOverflow.o2, subsOverflow.o3, subsOverflow.o4, subsOverflow.o6]) {
      assert.equal(section.truncated, true, '1,001 subscriptions flag all dependent metrics before scope filtering');
    }
    console.log('✓ sentinel caps: subscriptions, daily allocations, consumed history, scoped funnel and review queue');
    console.log('✓ funnel metrics isolate live customers from simulator and marked test conversations');
    // Claude and Gemini side by side: a customer belongs to who answered first, and what they did before that answer proves nothing.
    assert.deepEqual((await loadModelCompare(db, 'live'))?.models, []);
    let k = 0; const said = (convId: string, name: string, minute: number, meta: Record<string, unknown> = {}, marker = {}) =>
      db.doc(`sanad_funnel_events/cmp${++k}`).set({ convId, name, meta, atMs: MODEL_COMPARE_SINCE_MS + minute * 60_000, transport: 'gateway', ...marker });
    await said('m1', 'ai_answered', 1, { by: 'anthropic' }); await said('m1', 'ai_answered', 3, { by: 'gemini-paid' }); await said('m1', 'payment_method_sent', 4, { method: 'instapay' }); await said('m1', 'activated', 9);
    await said('m2', 'activated', 1); await said('m2', 'payment_method_sent', 1); await said('m2', 'ai_answered', 2, { by: 'gemini-paid' }); await said('m2', 'ai_rejected', 3, { by: 'gemini-paid', reason: 'price' });
    await said('m3', 'ai_answered', 5, { by: 'gemini-paid' }); await said('m3', 'activated', 20); await said('m4', 'ai_answered', 1, { by: 'anthropic' }, { test: true }); await said('m5', 'ai_answered', 1);
    assert.deepEqual(await loadModelCompare(db, 'live'), { sinceMs: MODEL_COMPARE_SINCE_MS, firstSale: { by: 'anthropic', atMs: MODEL_COMPARE_SINCE_MS + 9 * 60_000 }, truncated: false, models: [
      { by: 'anthropic', customers: 1, answers: 1, dropped: 0, toPay: 1, paid: 1 }, { by: 'gemini-paid', customers: 2, answers: 4, dropped: 1, toPay: 0, paid: 1 }] });
    // The two conversations side by side (#171): an event without a style is an older customer and counts for neither.
    const chat = (convId: string, style: string | null, names: string[], marker = {}) => Promise.all(names.map((name, i) =>
      db.doc(`sanad_funnel_events/${convId}_${i}`).set({ convId, name, atMs: CHAT_COMPARE_SINCE_MS + i, transport: 'gateway', ...(style ? { chat: style } : {}), ...marker })));
    await chat('s1', 'guided', ['started', 'jobs_listed', 'jobs_listed', 'payment_method_sent', 'activated']); await chat('s2', 'guided', ['started']);
    await chat('s3', 'classic', ['started', 'jobs_listed', 'preview_shown']); await chat('s4', null, ['started', 'activated']); await chat('s5', 'guided', ['started', 'activated'], { transport: 'sim' });
    assert.deepEqual(await loadChatCompare(db, 'live'), { truncated: false, styles: [{ style: 'guided', customers: 2, jobs: 1, toPay: 1, paid: 1 }, { style: 'classic', customers: 1, jobs: 1, toPay: 0, paid: 0 }] });
    // Its switch: nobody until an admin says so, each change with who made it, and the next new customer is drawn from it.
    assert.equal((await readChatConfig(db)).share, 0);
    for (const bad of [null, {}, { share: 2 }, { share: -1 }, { share: '1' }, { share: 1, extra: true }, { reads: 'yes' }]) assert.deepEqual(await saveChatConfig(db, bad, { by: 'admin1', nowMs }), { ok: false });
    assert.deepEqual(await saveChatConfig(db, { share: 1 }, { by: 'admin1', nowMs }), { ok: true, config: { share: 1, reads: false, updatedBy: 'admin1', updatedAtMs: nowMs } });
    const audits = await db.collection('sanad_config_audit').where('doc', '==', 'chat').get();
    assert.deepEqual(audits.docs.map(d => [d.data().by, d.data().before.share, d.data().after.share]), [['admin1', 0, 1]]);
    const fresh = (convId: string) => ensureConversation(db, { convId, numberHash: 'h', transport: 'gateway', gateway: { conversationId: convId, session: SESSION }, nowMs } as Parameters<typeof ensureConversation>[1]);
    assert.equal((await fresh('n1')).state.style, 'guided');
    // #176: the reading has its own switch, and neither touches the other. Whoever started without it was never told, so it does not begin in the middle.
    assert.deepEqual(await saveChatConfig(db, { reads: true }, { by: 'admin1', nowMs }), { ok: true, config: { share: 1, reads: true, updatedBy: 'admin1', updatedAtMs: nowMs } });
    assert.deepEqual([(await fresh('n3')).state.style, (await fresh('n3')).state.reads, (await fresh('n1')).state.reads], ['guided', true, undefined]);
    await saveChatConfig(db, { share: 0 }, { by: 'admin1', nowMs });
    assert.deepEqual([(await fresh('n2')).state.style, (await fresh('n2')).state.reads], ['classic', true]); assert.equal((await fresh('n1')).state.style, 'guided', 'who started keeps their style');
    console.log('✓ metrics: O1 per working day, O2/O3 unknowns apart, O4 day-14 cutoff, spend, 99 counter, kill criteria');
  } finally { mock.restoreAll(); await deleteApp(app); }
}
main().catch(error => { console.error(error); console.error('Metrics emulator suite failed'); process.exitCode = 1; });
