import type { EpisodeMessage, ShiftWindow } from './episodes';

export type Interval = [number, number];
export function mergeIntervals(intervals: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const [s, e] of [...intervals].sort((a, b) => a[0] - b[0])) {
    if (e <= s) {
      continue;
    }
    const last = out[out.length - 1];
    if (last && s <= last[1]) {
      last[1] = Math.max(last[1], e);
    }
    else {
      out.push([s, e]);
    }
  }
  return out;
}
// ق12: ten minutes after each actual human reply, clipped to scheduled work.
// Phase 6 may supply quiet-available presence intervals through extraIntervals.
export function activeTime(uid: string, messages: EpisodeMessage[], shiftWindows: ShiftWindow[], extraIntervals: Interval[] = []) {
  const raw: Interval[] = [
    ...extraIntervals,
    ...messages
      .filter(m => m.direction === 'outbound' && m.actor === 'human' && m.uid === uid)
      .map(m => [m.atMs, m.atMs + 600000] as Interval)];
  const intervals = mergeIntervals(raw.flatMap(([s, e]) => shiftWindows
    .map(w => [Math.max(s, w.startMs), Math.min(e, w.endMs)] as Interval)));
  return { intervals, totalMinutes: intervals.reduce((sum, [s, e]) => sum + (e - s) / 60000, 0) };
}

