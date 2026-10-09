import { businessYmd, businessHour, businessStartOfDayMsForYmd } from '../tz';
import { cycleBounds, cycleKeyFor, nextYmd } from './cycle';
import { mergeIntervals } from './active-time';

export interface TodayDaily {
  uid: string; ymd: string;
  firstReplies?: { count: number; sumSec: number };
  activeIntervals?: { s: number; e: number }[];
}
export type SourceAvailability = { available: true } | { available: false; reason: string };
export interface Decision { label: string; count: number; href: string; availability?: SourceAvailability }
export interface TodayPayload {
  scope: 'team' | 'personal'; generatedAt: number;
  sources?: Record<string, SourceAvailability>;
  waiting: number; oldestWaitSec: number | null; online: number | null; aiWaiting: number | null;
  collectedToday: number | null; firstReplyMeanSec: number | null;
  heatmap: { ymd: string; hours: number[] }[];
  cycle: { key: string; collected: number | null; target: number; progress: number | null; daysLeft: number; score: number | null };
  decisions: Decision[]; incomplete: boolean;
}
export function aggregateToday(input: {
  now: number; scope: TodayPayload['scope']; days: TodayDaily[]; dailyComplete: boolean;
  waiting: number; oldestMs: number | null; online: number | null; aiWaiting: number | null;
  collectedToday: number | null; cycleCollected: number | null; scores: number[]; decisions: Decision[];
}): TodayPayload {
  const today = businessYmd(input.now);
  const days = input.days.filter(d => d.uid !== '_team');
  const replies = days.filter(d => d.ymd === today);
  const count = replies.reduce((s, d) => s + (d.firstReplies?.count ?? 0), 0);
  const key = cycleKeyFor(input.now);
  const heatmap = Array.from({ length: 7 }, (_, i) => ({ ymd: nextYmd(today, i - 6), hours: Array<number>(24).fill(0) }));
  // Activity minutes, not fabricated hourly message counts. Merge overlapping intervals per person.
  for (const uid of new Set(days.map(d => d.uid))) {
    const intervals = mergeIntervals(days.filter(d => d.uid === uid).flatMap(d => (d.activeIntervals ?? []).map(v => [v.s, v.e] as [number, number])));
    for (const [s, e] of intervals) {
      const floor = businessStartOfDayMsForYmd(heatmap[0].ymd);
      for (let minute = Math.max(floor, Math.floor(s / 60000) * 60000); minute < Math.min(e, input.now); minute += 60000) {
        const row = heatmap.find(d => d.ymd === businessYmd(minute));
        if (row) row.hours[businessHour(minute)] += (Math.min(e, minute + 60000, input.now) - Math.max(s, minute)) / 60000;
      }
    }
  }
  const scores = input.scores.filter(Number.isFinite);
  return {
    scope: input.scope, generatedAt: input.now, waiting: input.waiting,
    oldestWaitSec: input.oldestMs == null ? null : Math.max(0, (input.now - input.oldestMs) / 1000),
    online: input.online, aiWaiting: input.aiWaiting, collectedToday: input.collectedToday,
    firstReplyMeanSec: input.dailyComplete && count ? replies.reduce((s, d) => s + (d.firstReplies?.sumSec ?? 0), 0) / count : null,
    heatmap,
    cycle: { key, collected: input.cycleCollected, target: 180000,
      progress: input.cycleCollected == null ? null : Math.max(0, Math.min(100, input.cycleCollected / 180000 * 100)),
      daysLeft: Math.max(0, Math.round((Date.parse(cycleBounds(key).endYmdExclusive) - Date.parse(today)) / 86400000)),
      score: scores.length ? scores.reduce((s, v) => s + v, 0) / scores.length : null },
    decisions: input.decisions, incomplete: !input.dailyComplete || input.collectedToday == null || input.cycleCollected == null,
  };
}