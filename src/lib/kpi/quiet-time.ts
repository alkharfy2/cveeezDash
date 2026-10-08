import { mergeIntervals, type Interval } from './active-time';
import type { ShiftWindow } from './episodes';

export function computeQuietAvailableIntervals(
  presenceOpenMinuteMarks: number[],
  waitingIntervals: Interval[],
  shiftWindows: ShiftWindow[],
  businessStartOfDayMs: number,
): Interval[] {
  const waiting = mergeIntervals(waitingIntervals.filter(([s, e]) => s < e));
  const presence = mergeIntervals(presenceOpenMinuteMarks
    .filter(m => Number.isInteger(m) && m >= 0)
    .flatMap(m => {
      const start = businessStartOfDayMs + m * 60000;
      return shiftWindows.map(w => [Math.max(start, w.startMs), Math.min(start + 60000, w.endMs)] as Interval);
    }).filter(([s, e]) => s < e));
  return presence.flatMap(([start, end]) => {
    const out: Interval[] = [];
    let cursor = start;
    for (const [s, e] of waiting) {
      if (e <= cursor || s >= end) continue;
      if (s > cursor) out.push([cursor, Math.min(s, end)]);
      cursor = Math.max(cursor, Math.min(e, end));
    }
    if (cursor < end) out.push([cursor, end]);
    return out;
  });
}
