/**
 * K2 metrics page (PLAN §1, brief §12, R10). One bounded read per section; every metric reports its unknowns
 * apart, and the two brief §12 kill criteria are flagged. Counts only: no names, phones, CVs or message text.
 *
 * Bounded collection reads, shared for 30 seconds after the route authenticates the operator.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { businessYmd, businessStartOfDayMsForYmd } from '@/lib/tz';
import { isWorkingDay, readSanadHolidays } from '../alloc/config';
import type { Allocation } from '../alloc/types';
import { DEFAULT_CAPS, LEDGER_COLLECTION, periodKey, type BudgetApi, type LedgerState } from '../budget/ledger';
import { shiftYmd } from '../daily/summary-store';
import { loadFunnelEvents, summarizeFunnel } from '../funnel/report';
import type { Subscription } from '../plans/types';
import { CUSTOMER_KILLS } from '../safety/kill';
import { dayKey } from '@/lib/gateway/gateway-autosend';
import { cachedGet } from '@/lib/client-cache';
import { SANAD_FUNNEL_EVENTS_COLLECTION } from '../funnel/store';
import type { FunnelEventName } from '../funnel/types';
import { liveReviewItems } from '../review/queue';
import type { TailoredRecord } from '../cv/application';

const DAY = 86_400_000, SANAD_SESSION = 'gw_cveeez_9b887060';
const count = async (q: FirebaseFirestore.Query) => (await q.count().get()).data().count;
const ratio = (n: number, d: number) => d > 0 ? n / d : null;
/** Since then Claude and Gemini answer half of the customers each, with the same instructions and the same guard (DECISIONS #155). */
export const MODEL_COMPARE_SINCE_MS = Date.parse('2026-12-24T15:00:00Z');
/** A customer belongs to the model that answered them first, and only what they did after that answer counts for it. */
export async function loadModelCompare(db: Firestore, scope: 'live' | 'test') {
  try {
    const read = (names: FunnelEventName[], limit: number) => db.collection(SANAD_FUNNEL_EVENTS_COLLECTION).where('name', 'in', names).where('atMs', '>=', MODEL_COMPARE_SINCE_MS)
      .orderBy('atMs', 'desc').select('name', 'meta', 'convId', 'atMs', 'transport', 'test').limit(limit + 1).get();
    const [answers, results] = await Promise.all([read(['ai_answered', 'ai_rejected'], 4000), read(['payment_method_sent', 'activated'], 1000)]);
    const inScope = (snap: typeof answers) => snap.docs.map(d => d.data()).filter(e => (e.transport === 'gateway' && e.test !== true) === (scope === 'live')).reverse();
    const first = new Map<string, { by: string; atMs: number }>(), models = new Map<string, { customers: Set<string>; answers: number; dropped: number; toPay: Set<string>; paid: Set<string> }>();
    const of = (by: string) => { if (!models.has(by)) models.set(by, { customers: new Set(), answers: 0, dropped: 0, toPay: new Set(), paid: new Set() }); return models.get(by)!; };
    for (const e of inScope(answers)) {
      // Before the consent only Claude may answer (#176): that says nothing about which of the two sells better.
      if (!e.meta?.by || e.meta.early) continue;
      const by = String(e.meta.by), model = of(by);
      model.answers++; if (e.name === 'ai_rejected') model.dropped++;
      if (!first.has(e.convId)) { first.set(e.convId, { by, atMs: e.atMs }); model.customers.add(e.convId); }
    }
    let firstSale: { by: string; atMs: number } | null = null;
    for (const e of inScope(results)) {
      const answered = first.get(e.convId);
      if (!answered || e.atMs < answered.atMs) continue;
      if (e.name === 'activated') { of(answered.by).paid.add(e.convId); firstSale ??= { by: answered.by, atMs: e.atMs }; } else of(answered.by).toPay.add(e.convId);
    }
    return { sinceMs: MODEL_COMPARE_SINCE_MS, firstSale, truncated: answers.size > 4000 || results.size > 1000,
      models: [...models].map(([by, m]) => ({ by, customers: m.customers.size, answers: m.answers, dropped: m.dropped, toPay: m.toPay.size, paid: m.paid.size })).sort((a, b) => a.by.localeCompare(b.by)) };
  } catch { return null; }
}
/** Since then half of the new customers get the guided conversation and half the classic one (DECISIONS #171). Only events that name their style count. */
export const CHAT_COMPARE_SINCE_MS = Date.parse('2026-12-25T00:00:00Z');
export async function loadChatCompare(db: Firestore, scope: 'live' | 'test') {
  try {
    const read = (names: FunnelEventName[], limit: number) => db.collection(SANAD_FUNNEL_EVENTS_COLLECTION).where('name', 'in', names).where('atMs', '>=', CHAT_COMPARE_SINCE_MS)
      .orderBy('atMs', 'desc').select('name', 'convId', 'atMs', 'transport', 'test', 'chat').limit(limit + 1).get();
    const [steps, results] = await Promise.all([read(['started', 'jobs_listed', 'preview_shown'], 4000), read(['payment_method_sent', 'activated'], 1000)]);
    const styles = (['guided', 'classic'] as const).map(style => ({ style, customers: new Set<string>(), jobs: new Set<string>(), toPay: new Set<string>(), paid: new Set<string>() }));
    for (const e of [...steps.docs, ...results.docs].map(d => d.data())) {
      const one = styles.find(({ style }) => style === e.chat);
      if (!one || (e.transport === 'gateway' && e.test !== true) !== (scope === 'live')) continue;
      (e.name === 'started' ? one.customers : e.name === 'payment_method_sent' ? one.toPay : e.name === 'activated' ? one.paid : one.jobs).add(e.convId);
    }
    return { truncated: steps.size > 4000 || results.size > 1000,
      styles: styles.map(({ style, customers, jobs, toPay, paid }) => ({ style, customers: customers.size, jobs: jobs.size, toPay: toPay.size, paid: paid.size })) };
  } catch { return null; }
}
/** Null = the (name, atMs) index is not there yet: the rest of the page must not fail with it. */
async function loadAiAnswers(db: Firestore, nowMs: number, scope: 'live' | 'test') {
  try {
    const snap = await db.collection(SANAD_FUNNEL_EVENTS_COLLECTION).where('name', 'in', ['ai_answered', 'ai_rejected']).where('atMs', '>=', nowMs - 7 * DAY)
      .orderBy('atMs', 'desc').select('name', 'meta', 'transport', 'test').limit(1001).get();
    const rows = snap.docs.slice(0, 1000).map(d => d.data()).filter(e => (e.transport === 'gateway' && e.test !== true) === (scope === 'live'));
    const tally = (values: string[]) => Object.entries(values.reduce<Record<string, number>>((all, v) => ({ ...all, [v]: (all[v] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1]);
    const rejected = rows.filter(e => e.name === 'ai_rejected');
    return { answered: rows.filter(e => e.name === 'ai_answered' && e.meta?.kind === 'answer').length, understood: rows.filter(e => e.name === 'ai_answered' && e.meta?.kind !== 'answer').length,
      rejected: rejected.length, reasons: tally(rejected.map(e => String(e.meta?.reason ?? 'unknown'))), providers: tally(rows.flatMap(e => e.meta?.by ? [String(e.meta.by)] : [])), truncated: snap.size > 1000 };
  } catch { return null; }
}
const dbKeys = new WeakMap<Firestore, number>();
let nextDbKey = 0;
const HISTORY_LIMIT = 10_000;

export async function metricsView(db: Firestore, nowMs: number, opts: { scope?: 'live' | 'test'; session?: string } = {}) {
  if (!dbKeys.has(db)) dbKeys.set(db, ++nextDbKey);
  // Display data only: authorization stays in the route; send authorization never uses this cache.
  const key = JSON.stringify(['sanad-metrics', dbKeys.get(db), opts.scope ?? 'live', opts.session ?? SANAD_SESSION]);
  return cachedGet(key, 30_000, () => loadMetricsView(db, nowMs, opts));
}

async function loadMetricsView(db: Firestore, nowMs: number, opts: { scope?: 'live' | 'test'; session?: string }) {
  const scope = opts.scope ?? 'live', session = opts.session ?? SANAD_SESSION, today = businessYmd(nowMs);
  const holidays = await readSanadHolidays(db);
  const subsSnap = await db.collection('sanad_subscriptions').where('status', 'in', ['active', 'expired', 'ended']).limit(1001).get();
  const subscriptionsTruncated = subsSnap.size > 1000;
  const subs = subsSnap.docs.slice(0, 1000).map(d => d.data() as Subscription).filter(s => (s.test === true) === (scope === 'test') && s.periods?.length);
  const active = subs.filter(s => s.status === 'active' && s.endsAtMs != null && s.endsAtMs > nowMs && s.expiredAtMs == null);
  const firstStart = (s: Subscription) => s.periods.find(p => p.kind === 'new')?.startMs ?? s.startedAtMs ?? null;

  // ── O1: fresh matching jobs per subscriber per working day (last 5 working days) ──
  // Today counts only once its allocation run is complete; before 08:45 it would read as a day with no jobs.
  const todayDone = (await db.doc(`sanad_alloc_runs/${today}`).get()).data()?.state === 'complete';
  const days: string[] = [];
  for (let d = todayDone ? today : shiftYmd(today, -1), guard = 0; days.length < 5 && guard < 20; d = shiftYmd(d, -1), guard++) if (isWorkingDay(d, holidays)) days.push(d);
  const o1 = [];
  for (const ymd of days) {
    const rows = await db.collection('sanad_allocations').where('digestYmd', '==', ymd).select('channel', 'scope', 'convId').limit(2001).get();
    const mine = rows.docs.slice(0, 2000).map(r => r.data() as Pick<Allocation, 'channel' | 'scope' | 'convId'>).filter(a => a.scope === scope);
    const start = businessStartOfDayMsForYmd(ymd);
    // A cancelled period stops counting when it was ended, not at its contractual end.
    const subscribers = subs.filter(s => (firstStart(s) ?? Infinity) < start + DAY && s.periods.some(p => p.startMs < start + DAY
      && Math.min(p.endMs, p.endedAtMs ?? Infinity, s.status === 'ended' ? s.expiredAtMs ?? Infinity : Infinity) > start)).length;
    const email = mine.filter(a => a.channel === 'email').length, kit = mine.filter(a => a.channel === 'kit').length;
    o1.push({ ymd, subscribers, email, kit, perSubscriber: ratio(email + kit, subscribers), emailPerSubscriber: ratio(email, subscribers),
      truncated: subscriptionsTruncated || rows.size > 2000 });
  }
  const o1Full = o1.filter(d => d.subscribers > 0);
  const supplyTruncated = subscriptionsTruncated || o1.some(d => d.truncated);
  const supplyBelow = supplyTruncated ? null : o1Full.length === 5 && o1Full.every(d => (d.perSubscriber ?? 0) < 3);

  // ── O2 interviews and O3 renewal at day 30 (from activation) ──
  const day30 = subs.filter(s => (firstStart(s) ?? Infinity) <= nowMs - 30 * DAY);
  const interviewed = day30.filter(s => s.periods.some(p => p.guarantee?.interviewReported)).length;
  const firstEnded = subs.filter(s => { const p = s.periods.find(x => x.kind === 'new'); return !!p && p.endMs <= nowMs; });
  const renewed = firstEnded.filter(s => s.periods.some(p => p.kind === 'renewal')).length;

  // ── O4: email sends → reported call/interview, per activation-week cohort, at its day-14 cutoff ──
  // One collection query replaces up to 1,000 separate customer history queries. The sentinel
  // is checked before scope/customer filtering so omitted rows can never look like complete data.
  const history = await db.collection('sanad_allocations').where('state', '==', 'consumed')
    .select('convId', 'channel', 'scope', 'consumedAtMs', 'outcomes').limit(HISTORY_LIMIT + 1).get();
  type HistoryRow = Pick<Allocation, 'convId' | 'channel' | 'scope' | 'consumedAtMs' | 'outcomes'>;
  const sentByCustomer = new Map<string, HistoryRow[]>();
  for (const doc of history.docs.slice(0, HISTORY_LIMIT)) {
    const row = doc.data() as HistoryRow;
    const rows = sentByCustomer.get(row.convId) ?? [];
    rows.push(row); sentByCustomer.set(row.convId, rows);
  }
  const historyTruncated = subscriptionsTruncated || history.size > HISTORY_LIMIT;
  const cohorts = new Map<string, { customers: number; sends: number; replied: number; unresolved: number; open: boolean }>();
  for (const s of subs) {
    const start = firstStart(s);
    if (start == null) continue;
    const week = shiftYmd(businessYmd(start), -((new Date(`${businessYmd(start)}T12:00:00Z`).getUTCDay() + 7) % 7)); // Sunday-start week
    const cutoff = start + 14 * DAY, c = cohorts.get(week) ?? { customers: 0, sends: 0, replied: 0, unresolved: 0, open: false };
    c.customers++; if (cutoff > nowMs) c.open = true;
    for (const a of sentByCustomer.get(s.convId) ?? []) {
      if (a.channel !== 'email' || a.scope !== scope || a.consumedAtMs == null || a.consumedAtMs > cutoff) continue;
      c.sends++;
      const reply = Math.min(a.outcomes?.called ?? Infinity, a.outcomes?.interview ?? Infinity);
      if (reply <= cutoff) c.replied++;
    }
    cohorts.set(week, c);
  }
  const o4 = [...cohorts.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([week, c]) => ({ week, ...c,
    rate: ratio(c.replied, c.sends), ownerReview: !historyTruncated && !c.open && c.sends < 20,
    belowTarget: historyTruncated ? null : !c.open && c.sends >= 20 && (c.replied / c.sends) < 0.04 }));

  // ── Spend vs caps (S7) and O6 unit cost ──
  const spend = await Promise.all((Object.keys(DEFAULT_CAPS) as BudgetApi[]).map(async api => {
    const caps = DEFAULT_CAPS[api], period = periodKey(nowMs, caps.anchorDay);
    const d = (await db.doc(`${LEDGER_COLLECTION}/${api}_${period}`).get()).data() ?? {};
    const total = typeof d.total === 'number' ? d.total : caps.total, used = (d.spent ?? 0) + (d.reserved ?? 0);
    const tasks = Object.entries((d.tasks ?? {}) as NonNullable<LedgerState['tasks']>).map(([task, t]) => ({ task, calls: t.calls, spent: t.spent })).sort((a, b) => b.spent - a.spent);
    return { api, period, tasks, spent: d.spent ?? 0, reserved: d.reserved ?? 0, freeUsed: d.freeUsed ?? 0, total, freePool: d.freePool ?? caps.freePool,
      share: ratio(used, total), alert: total > 0 && used / total >= 0.8 ? '80' : total > 0 && used / total >= 0.5 ? '50' : null };
  }));
  const llm = spend.find(s => s.api === 'llm')!;
  // The ledger is shared by live and test work (both count against the cap): per-subscriber cost is a live figure only.
  const llmUsdPerSubscriber = scope === 'live' && active.length ? (llm.spent / 1_000_000) / active.length : null;

  // ── The model's answers to customers, last 7 days: how many were sent, how many the guard dropped, and why ──
  const [aiAnswers, modelCompare, chatCompare] = await Promise.all([loadAiAnswers(db, nowMs, scope), loadModelCompare(db, scope), loadChatCompare(db, scope)]);

  // ── O7 funnel, last 7 days ──
  const funnel = summarizeFunnel(await loadFunnelEvents(db, nowMs - 7 * DAY, nowMs, 5000, scope));
  // The shared funnel loader returns a scope-filtered array. A bounded count detects
  // overflow before that filtering, including when most sampled events belong to another scope.
  const funnelTruncated = await count(db.collection(SANAD_FUNNEL_EVENTS_COLLECTION)
    .where('atMs', '>=', nowMs - 7 * DAY).where('atMs', '<', nowMs).limit(5001)) > 5000;

  // ── Number 99 today (S5): the shared counter, Sanad's kinds, the failure halt ──
  const [limits, health] = await db.getAll(db.doc(`gateway_autosend_limits/${session}_${dayKey(new Date(nowMs))}`),
    db.doc(`gateway_number_health/${session}`));
  const l = limits.data() ?? {}, kinds: Record<string, number> = {};
  for (const [k, v] of Object.entries(l)) if (k.endsWith('Count') && typeof v === 'number') kinds[k.slice(0, -5)] = v;
  const haltedUntilMs = typeof health.data()?.haltedUntilMs === 'number' ? health.data()!.haltedUntilMs : null;

  // ── Operations: review queue, kills ──
  const reviewQ = db.collection('sanad_tailored').where('status', '==', 'needs_review');
  const [oldest, kills] = await Promise.all([
    // The existing index is (status, createdAtMs DESC): read the newest 200 and take the oldest of them.
    reviewQ.orderBy('createdAtMs', 'desc').select('status', 'allocId', 'applicationId', 'subjectId', 'postingId', 'vacancyId', 'createdAtMs', 'convId')
      .limit(201).get(), count(db.collection(CUSTOMER_KILLS).where('killed', '==', true))]);
  const live = await liveReviewItems(db, oldest.docs.slice(0, 200).map(d => ({ ...d.data() as TailoredRecord, applicationId: d.id })));

  return {
    scope, today, asOfMs: nowMs, subscribers: { active: active.length, total: subs.length, truncated: subscriptionsTruncated },
    o1: { days: o1, target: 3, supplyBelowAWeek: supplyBelow, truncated: supplyTruncated },
    o2: { denominator: day30.length, interviewReported: interviewed, rate: ratio(interviewed, day30.length), target: 0.4, truncated: subscriptionsTruncated,
      unknown: day30.length - interviewed, unknownNote: 'no_report_is_unknown' },
    o3: { denominator: firstEnded.length, renewed, rate: ratio(renewed, firstEnded.length), target: 0.3, hiredNotTracked: true, truncated: subscriptionsTruncated },
    o4: { cohorts: o4, target: 0.04, truncated: historyTruncated },
    o6: { llmUsdPerSubscriber, moderatorMinutes: null, targetEgp: 250, truncated: subscriptionsTruncated },
    o7: { ...funnel, truncated: funnelTruncated }, spend, aiAnswers, modelCompare, chatCompare,
    number: { session, count: typeof l.count === 'number' ? l.count : 0, cap: 80, kinds, haltedUntilMs },
    // Spend, the number's counter and these operations counts are shared by both scopes (labelled so on the page).
    ops: { reviewWaiting: live.length, oldestReviewMs: live.length ? Math.min(...live.map(i => i.record.createdAtMs)) : null,
      oldestApprox: oldest.size > 200, truncated: oldest.size > 200, killedCustomers: kills },
    killCriteria: { supplyBelowSeats: supplyBelow, earlySignalBelow4pct: historyTruncated ? null : o4.some(c => c.belowTarget) },
  };
}
export type SanadMetricsView = Awaited<ReturnType<typeof metricsView>>;
