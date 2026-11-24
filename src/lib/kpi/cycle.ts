import { businessYmd, businessStartOfDayMsForYmd, businessWeekday } from '../tz';
import type { DayOfWeek } from '../shift-types';

// Set to the real deployment date when assignment logging goes live.
export const ASSIGNMENT_LOG_SINCE = '2026-10-08';
export const KPI_EPOCH_MS = businessStartOfDayMsForYmd('2026-10-01');
/** Ceiling for "every moderator account" reads (active + deactivated). 32 broke production on Oct-10. */
export const TEAM_READ_CAP = 300;
/** Reserve one overflow row within Firestore's 10000-document query limit. */
export const TEAM_MONEY_CAP = 9999;
export function nextYmd(ymd: string, days = 1): string {
  const d = new Date(ymd + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function cycleBounds(key: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(key) || key < '2026-10') {
    throw new RangeError('Invalid cycle');
  }
  const [y, m] = key.split('-').map(Number);
  const next = new Date(Date.UTC(y, m, 9)).toISOString().slice(0, 10);
  // ق39: October 1–8 belong to the inaugural cycle.
  const startYmd = key + (key === '2026-10' ? '-01' : '-09');
  return {
    startMs: businessStartOfDayMsForYmd(startYmd),
    endMs: businessStartOfDayMsForYmd(next),
    startYmd,
    endYmdExclusive: next
  };
}
export function cycleKeyFor(ms: number): string {
  const ymd = businessYmd(ms);
  if (ymd >= '2026-10-01' && ymd < '2026-11-09') {
    return '2026-10';
  }
  if (Number(ymd.slice(8)) >= 9) {
    return ymd.slice(0, 7);
  }
  const d = new Date(ymd + 'T00:00:00Z');
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
}
export function cycleYmds(key: string): string[] {
  const b = cycleBounds(key);
  const days: string[] = [];
  for (let d = b.startYmd; d < b.endYmdExclusive; d = nextYmd(d)) {
    days.push(d);
  }
  return days;
}
export function workingDays(key: string, weeklyOff: DayOfWeek[] = ['friday'], throughYmd?: string): number {
  return cycleYmds(key)
    .filter(d => (!throughYmd || d <= throughYmd) && !weeklyOff.includes(businessWeekday(businessStartOfDayMsForYmd(d)))).length;
}

