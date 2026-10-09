import { aggregateWeekly, performanceMetrics } from './weekly';
import { rankTeam, REPLY_TARGET_SEC, type Scorecard } from './rank';
import type { Daily } from './server/processor';
import { cycleBounds, cycleYmds } from './cycle';
import { businessStartOfDayMsForYmd, businessWeekday, businessYmd } from '../tz';

export interface PerformanceSource { uid: string; name: string; days: Daily[]; card: Scorecard }
export function teamPerformance(cycle: string, sources: PerformanceSource[], now = Date.now()) {
  const bounds = cycleBounds(cycle);
  const rank = rankTeam(sources);
  const workdays = cycleYmds(cycle).filter(d => businessWeekday(businessStartOfDayMsForYmd(d)) !== 'friday');
  const elapsed = workdays.filter(d => d < businessYmd(Math.min(now, bounds.endMs))).length;
  return sources.map(s => {
    const days = s.days.filter(d => d.uid === s.uid && d.cycleKey === cycle && d.ymd >= bounds.startYmd && d.ymd < bounds.endYmdExclusive);
    const metrics = performanceMetrics(days, s.uid, s.name);
    const targetPace = workdays.length ? s.card.targetActive * elapsed / workdays.length : 0;
    const flags: { label: string; variant: 'warning' | 'danger' }[] = [];
    if (metrics.meanSec !== null && metrics.meanSec > REPLY_TARGET_SEC) flags.push({ label: 'أول رد أبطأ من الهدف', variant: 'warning' });
    if (metrics.activeMinutes < targetPace) flags.push({ label: 'النشاط أقل من وتيرة الهدف', variant: 'warning' });
    if (metrics.unanswered > 0) flags.push({ label: 'محادثات بدون رد', variant: 'danger' });
    return { uid: s.uid, name: s.name, metrics, weekly: aggregateWeekly(cycle, days, s.uid), scorecard: s.card, rank: rank(s.uid), targetPace, flags };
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
  return { cycle, metrics: own.metrics, weekly: own.weekly, scorecard: own.scorecard, rank: own.rank, targetPace: own.targetPace, teamAverage, replyTargetSec: REPLY_TARGET_SEC };
}
export type PrivatePerformance = ReturnType<typeof privatePerformance>;
