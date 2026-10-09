import { aggregateDaily } from './aggregate';
import { cycleBounds, nextYmd } from './cycle';
import type { Daily } from './server/processor';

export function cycleWeeks(cycle: string) {
  const bounds = cycleBounds(cycle);
  const weeks: { startYmd: string; endYmdExclusive: string }[] = [];
  let start = bounds.startYmd;
  while (start < bounds.endYmdExclusive) {
    let end = nextYmd(start);
    while (end < bounds.endYmdExclusive && new Date(end + 'T00:00:00Z').getUTCDay() !== 6) {
      end = nextYmd(end);
    }
    weeks.push({ startYmd: start, endYmdExclusive: end });
    start = end;
  }
  return weeks;
}
export function performanceMetrics(days: Daily[], uid: string, name = uid) {
  return { ...aggregateDaily(days, uid, name), lateStartMinutes: days.reduce((sum, d) => sum + (d.lateStartMinutes ?? 0), 0) };
}
export function aggregateWeekly(cycle: string, days: Daily[], uid: string) {
  return cycleWeeks(cycle).map(week => ({
    ...week,
    ...performanceMetrics(days.filter(d => d.uid === uid && d.cycleKey === cycle && d.ymd >= week.startYmd && d.ymd < week.endYmdExclusive), uid)
  }));
}
