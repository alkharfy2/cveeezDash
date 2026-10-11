import { aggregateWeekly, performanceMetrics } from './weekly';
import { rankTeam, type Scorecard } from './rank';
import type { Daily } from './server/processor';
import { cycleBounds, cycleYmds, nextYmd } from './cycle';
import { businessStartOfDayMsForYmd, businessWeekday, businessYmd } from '../tz';

/** A statement sale line reduced to what a period total needs (counted = unflagged, or confirmed by the owner). */
export interface SaleAmount { date: number; amount: number; counted: boolean }
export interface PerformanceSource { uid: string; name: string; days: Daily[]; card: Scorecard; sales?: SaleAmount[] }

/**
 * ق14 «التطور أسبوع بأسبوع»: the last 7 COMPLETED days against the 7 before, and yesterday against the same weekday a
 * week earlier (the day before is often a Friday). Today is left out so a half-finished day never reads as a bad one.
 */
export function periodWindows(cycle: string, now = Date.now()) {
  const bounds = cycleBounds(cycle);
  const today = businessYmd(now);
  const end = today < bounds.endYmdExclusive ? today : bounds.endYmdExclusive;
  const span = (from: number, to: number) => ({ fromYmd: nextYmd(end, -from), toYmdExclusive: nextYmd(end, -to) });
  return { last7: span(7, 0), prev7: span(14, 7), yesterday: span(1, 0), lastWeekDay: span(8, 7), cycleStartYmd: bounds.startYmd };
}
function periodMetrics(s: PerformanceSource, days: Daily[], w: { fromYmd: string; toYmdExclusive: string }, cycleStartYmd: string) {
  const m = performanceMetrics(days.filter(d => d.ymd >= w.fromYmd && d.ymd < w.toYmdExclusive), s.uid, s.name);
  const startMs = businessStartOfDayMsForYmd(w.fromYmd), endMs = businessStartOfDayMsForYmd(w.toYmdExclusive);
  return {
    ...w,
    // Days before the cycle start are not loaded for this cycle — the screen says so instead of showing a false drop.
    complete: w.fromYmd >= cycleStartYmd,
    collected: s.sales ? s.sales.reduce((sum, l) => sum + (l.counted && l.date >= startMs && l.date < endMs ? l.amount : 0), 0) : null,
    distinctCustomers: m.distinctCustomers, medianSec: m.medianSec, meanSec: m.meanSec, activeMinutes: m.activeMinutes,
    replyDelayMinutes: m.replyDelayMinutes, lateStartMinutes: m.lateStartMinutes, unanswered: m.unanswered,
  };
}
export type PeriodMetrics = ReturnType<typeof periodMetrics>;
export type PeriodKey = 'last7' | 'prev7' | 'yesterday' | 'lastWeekDay';

export function teamPerformance(cycle: string, sources: PerformanceSource[], now = Date.now()) {
  const bounds = cycleBounds(cycle);
  const rank = rankTeam(sources);
  const workdays = cycleYmds(cycle).filter(d => businessWeekday(businessStartOfDayMsForYmd(d)) !== 'friday');
  const elapsed = workdays.filter(d => d < businessYmd(Math.min(now, bounds.endMs))).length;
  const windows = periodWindows(cycle, now);
  return sources.map(s => {
    const days = s.days.filter(d => d.uid === s.uid && d.cycleKey === cycle && d.ymd >= bounds.startYmd && d.ymd < bounds.endYmdExclusive);
    const metrics = performanceMetrics(days, s.uid, s.name);
    const targetPace = workdays.length ? s.card.targetActive * elapsed / workdays.length : 0;
    const flags: { label: string; variant: 'warning' | 'danger' }[] = [];
    if (metrics.meanSec !== null && metrics.meanSec > s.card.rows[5].target) flags.push({ label: 'أول رد أبطأ من الهدف', variant: 'warning' });
    if (metrics.activeMinutes < targetPace) flags.push({ label: 'النشاط أقل من وتيرة الهدف', variant: 'warning' });
    if (metrics.unanswered > 0) flags.push({ label: 'محادثات بدون رد', variant: 'danger' });
    const periods = Object.fromEntries((['last7', 'prev7', 'yesterday', 'lastWeekDay'] as const)
      .map(key => [key, periodMetrics(s, days, windows[key], windows.cycleStartYmd)])) as Record<PeriodKey, PeriodMetrics>;
    return { uid: s.uid, name: s.name, metrics, weekly: aggregateWeekly(cycle, days, s.uid), scorecard: s.card, rank: rank(s.uid), targetPace, flags, periods };
  });
}
export type TeamMember = ReturnType<typeof teamPerformance>[number];
const averageKeys = ['meanSec', 'medianSec', 'countedEpisodes', 'activeMinutes', 'distinctCustomers', 'replyDelayMinutes', 'lateStartMinutes', 'unanswered', 'humanMessages', 'placeholders', 'aiFirstExcluded'] as const;
export function privatePerformance(cycle: string, uid: string, team: TeamMember[]) {
  const own = team.find(m => m.uid === uid);
  if (!own) throw new RangeError('Moderator not found');
  const teamAverage = Object.fromEntries(averageKeys.map(key => {
    const values = team.map(m => m.metrics[key]).filter((v): v is number => v !== null);
    return [key, values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null];
  })) as Record<typeof averageKeys[number], number | null>;
  // Explicit projection: no source docs, customer IDs, attendance, sales, or peer records.
  return { cycle, metrics: own.metrics, weekly: own.weekly, scorecard: own.scorecard, rank: own.rank, targetPace: own.targetPace, teamAverage, replyTargetSec: own.scorecard.rows[5].target };
}
export type PrivatePerformance = ReturnType<typeof privatePerformance>;
