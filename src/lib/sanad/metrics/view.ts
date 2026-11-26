/**
 * K2 metrics page (PLAN §1, brief §12, R10). One bounded read per section; every metric reports its unknowns
 * apart, and the two brief §12 kill criteria are flagged. Counts only: no names, phones, CVs or message text.
 *
 * Reads at pilot scale (≤ ~50 subscribers): ≈ 5 × allocation days + subscriptions + a few counters and aggregations.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { businessYmd, businessStartOfDayMsForYmd } from '@/lib/tz';
import { isWorkingDay, readSanadHolidays } from '../alloc/config';
import type { Allocation } from '../alloc/types';
import { DEFAULT_CAPS, LEDGER_COLLECTION, periodKey, type BudgetApi } from '../budget/ledger';
import { shiftYmd } from '../daily/summary-store';
import { loadFunnelEvents, summarizeFunnel } from '../funnel/report';
import type { Subscription } from '../plans/types';
import { CUSTOMER_KILLS } from '../safety/kill';
import { dayKey } from '@/lib/gateway/gateway-autosend';

const DAY = 86_400_000, SANAD_SESSION = 'gw_cveeez_9b887060';
const count = async (q: FirebaseFirestore.Query) => (await q.count().get()).data().count;
const ratio = (n: number, d: number) => d > 0 ? n / d : null;

export async function metricsView(db: Firestore, nowMs: number, opts: { scope?: 'live' | 'test'; session?: string } = {}) {
  const scope = opts.scope ?? 'live', session = opts.session ?? SANAD_SESSION, today = businessYmd(nowMs);
  const holidays = await readSanadHolidays(db);
  const subsSnap = await db.collection('sanad_subscriptions').where('status', 'in', ['active', 'expired', 'ended']).limit(1000).get();
  const subs = subsSnap.docs.map(d => d.data() as Subscription).filter(s => (s.test === true) === (scope === 'test') && s.periods?.length);
  const active = subs.filter(s => s.status === 'active' && s.endsAtMs != null && s.endsAtMs > nowMs && s.expiredAtMs == null);
  const firstStart = (s: Subscription) => s.periods.find(p => p.kind === 'new')?.startMs ?? s.startedAtMs ?? null;

  // ── O1: fresh matching jobs per subscriber per working day (last 5 working days) ──
  // Today counts only once its allocation run is complete; before 08:45 it would read as a day with no jobs.
  const todayDone = (await db.doc(`sanad_alloc_runs/${today}`).get()).data()?.state === 'complete';
  const days: string[] = [];
  for (let d = todayDone ? today : shiftYmd(today, -1), guard = 0; days.length < 5 && guard < 20; d = shiftYmd(d, -1), guard++) if (isWorkingDay(d, holidays)) days.push(d);
  const o1 = [];
  for (const ymd of days) {
    const rows = await db.collection('sanad_allocations').where('digestYmd', '==', ymd).select('channel', 'scope', 'convId').limit(2000).get();
    const mine = rows.docs.map(r => r.data() as Pick<Allocation, 'channel' | 'scope' | 'convId'>).filter(a => a.scope === scope);
    const start = businessStartOfDayMsForYmd(ymd);
    const subscribers = subs.filter(s => (firstStart(s) ?? Infinity) < start + DAY && s.periods.some(p => p.startMs < start + DAY && p.endMs > start)).length;
    const email = mine.filter(a => a.channel === 'email').length, kit = mine.filter(a => a.channel === 'kit').length;
    o1.push({ ymd, subscribers, email, kit, perSubscriber: ratio(email + kit, subscribers), emailPerSubscriber: ratio(email, subscribers) });
  }
  const o1Full = o1.filter(d => d.subscribers > 0);
  const supplyBelow = o1Full.length === 5 && o1Full.every(d => (d.perSubscriber ?? 0) < 3);

  // ── O2 interviews and O3 renewal at day 30 (from activation) ──
  const day30 = subs.filter(s => (firstStart(s) ?? Infinity) <= nowMs - 30 * DAY);
  const interviewed = day30.filter(s => s.periods.some(p => p.guarantee?.interviewReported)).length;
  const firstEnded = subs.filter(s => { const p = s.periods.find(x => x.kind === 'new'); return !!p && p.endMs <= nowMs; });
  const renewed = firstEnded.filter(s => s.periods.some(p => p.kind === 'renewal')).length;

  // ── O4: email sends → reported call/interview, per activation-week cohort, at its day-14 cutoff ──
  const cohorts = new Map<string, { customers: number; sends: number; replied: number; unresolved: number; open: boolean }>();
  for (const s of subs) {
    const start = firstStart(s);
    if (start == null) continue;
    const week = shiftYmd(businessYmd(start), -((new Date(`${businessYmd(start)}T12:00:00Z`).getUTCDay() + 7) % 7)); // Sunday-start week
    const cutoff = start + 14 * DAY, c = cohorts.get(week) ?? { customers: 0, sends: 0, replied: 0, unresolved: 0, open: false };
    c.customers++; if (cutoff > nowMs) c.open = true;
    const sent = await db.collection('sanad_allocations').where('convId', '==', s.convId).where('state', '==', 'consumed')
      .select('channel', 'scope', 'consumedAtMs', 'outcomes', 'needsReview').limit(500).get();
    for (const r of sent.docs) {
      const a = r.data() as Pick<Allocation, 'channel' | 'scope' | 'consumedAtMs' | 'outcomes' | 'needsReview'>;
      if (a.channel !== 'email' || a.scope !== scope || a.consumedAtMs == null || a.consumedAtMs > cutoff) continue;
      c.sends++;
      const reply = Math.min(a.outcomes?.called ?? Infinity, a.outcomes?.interview ?? Infinity);
      if (reply <= cutoff) c.replied++;
    }
    cohorts.set(week, c);
  }
  const o4 = [...cohorts.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([week, c]) => ({ week, ...c,
    rate: ratio(c.replied, c.sends), ownerReview: !c.open && c.sends < 20, belowTarget: !c.open && c.sends >= 20 && (c.replied / c.sends) < 0.04 }));

  // ── Spend vs caps (S7) and O6 unit cost ──
  const spend = await Promise.all((Object.keys(DEFAULT_CAPS) as BudgetApi[]).map(async api => {
    const caps = DEFAULT_CAPS[api], period = periodKey(nowMs, caps.anchorDay);
    const d = (await db.doc(`${LEDGER_COLLECTION}/${api}_${period}`).get()).data() ?? {};
    const total = typeof d.total === 'number' ? d.total : caps.total, used = (d.spent ?? 0) + (d.reserved ?? 0);
    return { api, period, spent: d.spent ?? 0, reserved: d.reserved ?? 0, freeUsed: d.freeUsed ?? 0, total, freePool: d.freePool ?? caps.freePool,
      share: ratio(used, total), alert: total > 0 && used / total >= 0.8 ? '80' : total > 0 && used / total >= 0.5 ? '50' : null };
  }));
  const llm = spend.find(s => s.api === 'llm')!;
  // The ledger is shared by live and test work (both count against the cap): per-subscriber cost is a live figure only.
  const llmUsdPerSubscriber = scope === 'live' && active.length ? (llm.spent / 1_000_000) / active.length : null;

  // ── O7 funnel, last 7 days ──
  const funnel = summarizeFunnel(await loadFunnelEvents(db, nowMs - 7 * DAY, nowMs, 5000, scope));

  // ── Number 99 today (S5): the shared counter, Sanad's kinds, the failure halt ──
  const [limits, health] = await db.getAll(db.doc(`gateway_autosend_limits/${session}_${dayKey(new Date(nowMs))}`),
    db.doc(`gateway_number_health/${session}`));
  const l = limits.data() ?? {}, kinds: Record<string, number> = {};
  for (const [k, v] of Object.entries(l)) if (k.endsWith('Count') && typeof v === 'number') kinds[k.slice(0, -5)] = v;
  const haltedUntilMs = typeof health.data()?.haltedUntilMs === 'number' ? health.data()!.haltedUntilMs : null;

  // ── Operations: review queue, kills ──
  const reviewQ = db.collection('sanad_tailored').where('status', '==', 'needs_review');
  const [reviewCount, oldest, kills] = await Promise.all([count(reviewQ),
    // The existing index is (status, createdAtMs DESC): read the newest 200 and take the oldest of them.
    reviewQ.orderBy('createdAtMs', 'desc').select('createdAtMs').limit(200).get(), count(db.collection(CUSTOMER_KILLS).where('killed', '==', true))]);

  return {
    scope, today, asOfMs: nowMs, subscribers: { active: active.length, total: subs.length },
    o1: { days: o1, target: 3, supplyBelowAWeek: supplyBelow },
    o2: { denominator: day30.length, interviewReported: interviewed, rate: ratio(interviewed, day30.length), target: 0.4,
      unknown: day30.length - interviewed, unknownNote: 'no_report_is_unknown' },
    o3: { denominator: firstEnded.length, renewed, rate: ratio(renewed, firstEnded.length), target: 0.3, hiredNotTracked: true },
    o4: { cohorts: o4, target: 0.04 },
    o6: { llmUsdPerSubscriber, moderatorMinutes: null, targetEgp: 250 },
    o7: funnel, spend,
    number: { session, count: typeof l.count === 'number' ? l.count : 0, cap: 80, kinds, haltedUntilMs },
    // Spend, the number's counter and these operations counts are shared by both scopes (labelled so on the page).
    ops: { reviewWaiting: reviewCount, oldestReviewMs: oldest.docs.at(-1)?.data().createdAtMs ?? null, oldestApprox: reviewCount > oldest.size, killedCustomers: kills },
    killCriteria: { supplyBelowSeats: supplyBelow, earlySignalBelow4pct: o4.some(c => c.belowTarget) },
  };
}
export type SanadMetricsView = Awaited<ReturnType<typeof metricsView>>;
