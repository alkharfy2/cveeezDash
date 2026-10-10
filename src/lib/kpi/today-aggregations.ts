import { businessYmd, businessHour, businessStartOfDayMsForYmd, businessWeekday } from '../tz';
import { cycleBounds, cycleKeyFor, nextYmd, workingDays } from './cycle';
import { mergeIntervals } from './active-time';
import { classifyTodayPresence, type TodayPresenceRow, type TodayPresenceStatus } from '../moderators/presence-classify';

const CYCLE_TARGET = 180000;

export interface TodayDaily {
  uid: string; ymd: string;
  firstReplies?: { count: number; sumSec: number };
  activeIntervals?: { s: number; e: number }[];
  customers?: string[];
  activeMinutes?: number;
  lateStartMinutes?: number;
}
export interface TodayMetrics {
  firstReplyMeanSec: number | null; customers: number; activeMinutes: number; lateStartMinutes: number;
}
export interface TodayStripRow extends TodayMetrics { uid: string; name: string; sales: number | null }
export interface TodayStatement { uid: string; name?: string; score: number | null }
export interface TodayPerson extends TodayPresenceRow { uid: string; name: string }
export function todayMetrics(days: TodayDaily[]): TodayMetrics {
  const count = days.reduce((sum, d) => sum + (d.firstReplies?.count ?? 0), 0);
  return {
    firstReplyMeanSec: count ? days.reduce((sum, d) => sum + (d.firstReplies?.sumSec ?? 0), 0) / count : null,
    customers: new Set(days.flatMap(d => d.customers ?? [])).size,
    activeMinutes: days.reduce((sum, d) => sum + (d.activeMinutes ?? 0), 0),
    lateStartMinutes: days.reduce((sum, d) => sum + (d.lateStartMinutes ?? 0), 0),
  };
}
export function forecastCollected(collected: number | null, elapsed: number, total: number): number | null {
  return collected == null || elapsed <= 0 ? null : Math.round(collected / elapsed * total);
}
export function feminineOrdinal(rank: number): string {
  return ['الأولى', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة', 'السادسة', 'السابعة', 'الثامنة', 'التاسعة', 'العاشرة'][rank - 1] ?? String(rank);
}
export function rankTodayStatements(statements: TodayStatement[]): TodayStatement[] {
  return [...statements].sort((a, b) => {
    const aScore = a.score != null && Number.isFinite(a.score) ? a.score : null;
    const bScore = b.score != null && Number.isFinite(b.score) ? b.score : null;
    return (aScore == null ? bScore == null ? 0 : 1 : bScore == null ? -1 : bScore - aScore) || a.uid.localeCompare(b.uid);
  });
}
export function rankScores(ranked: TodayStatement[]): (number | null)[] {
  let rank = 0;
  return ranked.map((s, i) => {
    if (s.score == null) return null;
    if (i === 0 || ranked[i - 1].score !== s.score) rank = i + 1;
    return rank;
  });
}
export type SourceAvailability = { available: true } | { available: false; reason: string };
export interface Decision { label: string; count: number; href: string; availability?: SourceAvailability }
export interface TodayPayload {
  scope: 'team' | 'personal'; generatedAt: number;
  sources?: Record<string, SourceAvailability>;
  olderWaiting: number; unassigned: number | null;
  waiting: number; oldestWaitSec: number | null; online: number | null; aiWaiting: number | null;
  collectedToday: number | null; firstReplyMeanSec: number | null;
  heatmap: { ymd: string; hours: number[] }[];
  cycle: { key: string; collected: number | null; target: number; progress: number | null; daysLeft: number; score: number | null; forecast: number | null };
  team?: {
    people: { uid: string; name: string; status: Exclude<TodayPresenceStatus, 'offline'> }[];
    strip: TodayStripRow[];
    todayTarget: number | null; todayProgress: number | null;
    ranking: { uid: string; name: string; score: number | null; rank: number | null }[];
  };
  personal?: { today: TodayMetrics; rank: { rank: number; total: number } | null; openTasks: number; pendingSwaps: number };
  decisions: Decision[]; incomplete: boolean;
}
export function aggregateToday(input: {
  now: number; scope: TodayPayload['scope']; days: TodayDaily[]; dailyComplete: boolean;
  olderWaiting?: number; unassigned?: number | null;
  waiting: number; oldestMs: number | null; online: number | null; aiWaiting: number | null;
  collectedToday: number | null; cycleCollected: number | null; scores: number[]; decisions: Decision[];
  viewerUid?: string; people?: TodayPerson[]; statements?: TodayStatement[];
  salesByUid?: Record<string, number | null>; openTasks?: number; pendingSwaps?: number;
}): TodayPayload {
  const today = businessYmd(input.now);
  const team = input.scope === 'team';
  // Privacy boundary: even broader injected inputs never become a personal response.
  const days = input.days.filter(d => d.uid !== '_team' && (team || d.uid === input.viewerUid));
  const replies = days.filter(d => d.ymd === today);
  const count = replies.reduce((s, d) => s + (d.firstReplies?.count ?? 0), 0);
  const key = cycleKeyFor(input.now);
  const totalWorkingDays = workingDays(key);
  const ranking = rankTodayStatements(input.statements ?? []);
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
  const scores = (team ? input.scores : (input.statements ?? []).filter(s => s.uid === input.viewerUid).map(s => s.score))
    .filter((score): score is number => typeof score === 'number' && Number.isFinite(score));
  const people = input.people ?? [];
  // Weekly off day: no target to chase today.
  const todayTarget = businessWeekday(businessStartOfDayMsForYmd(today)) === 'friday' ? null : CYCLE_TARGET / totalWorkingDays;
  const ranks = rankScores(ranking);
  const rankIndex = ranking.findIndex(s => s.uid === input.viewerUid);
  // Forecast from finished working days only: a half-done today would drag the pace down.
  const priorCollected = input.cycleCollected == null || input.collectedToday == null ? null : Math.max(0, input.cycleCollected - input.collectedToday);
  const presenceOrder = { absent: 0, idle: 1, away: 2, online: 3 };
  return {
    scope: input.scope, generatedAt: input.now, waiting: input.waiting,
    olderWaiting: input.olderWaiting ?? 0, unassigned: team ? input.unassigned ?? 0 : null,
    oldestWaitSec: input.oldestMs == null ? null : Math.max(0, (input.now - input.oldestMs) / 1000),
    online: team ? input.online : null, aiWaiting: team ? input.aiWaiting : null, collectedToday: input.collectedToday,
    firstReplyMeanSec: input.dailyComplete && count ? replies.reduce((s, d) => s + (d.firstReplies?.sumSec ?? 0), 0) / count : null,
    heatmap,
    cycle: { key, collected: input.cycleCollected, target: CYCLE_TARGET,
      progress: input.cycleCollected == null ? null : Math.max(0, Math.min(100, input.cycleCollected / CYCLE_TARGET * 100)),
      daysLeft: Math.max(0, Math.round((Date.parse(cycleBounds(key).endYmdExclusive) - Date.parse(today)) / 86400000)),
      score: scores.length ? scores.reduce((s, v) => s + v, 0) / scores.length : null,
      forecast: forecastCollected(priorCollected, workingDays(key, ['friday'], nextYmd(today, -1)), totalWorkingDays) },
    ...(team ? { team: {
      people: people.map(p => ({ uid: p.uid, name: p.name, status: classifyTodayPresence(p, input.now) }))
        .filter((p): p is { uid: string; name: string; status: Exclude<TodayPresenceStatus, 'offline'> } => p.status !== 'offline')
        .sort((a, b) => presenceOrder[a.status] - presenceOrder[b.status] || a.name.localeCompare(b.name)),
      strip: people.filter(p => p.isOnScheduledShift || replies.some(d => d.uid === p.uid) || (input.salesByUid?.[p.uid] ?? 0) > 0)
        .map(p => ({ uid: p.uid, name: p.name, ...todayMetrics(replies.filter(d => d.uid === p.uid)), sales: input.salesByUid?.[p.uid] ?? null })),
      todayTarget, todayProgress: input.collectedToday == null || todayTarget == null ? null : Math.max(0, Math.min(100, input.collectedToday / todayTarget * 100)),
      ranking: ranking.map((s, i) => ({ uid: s.uid, name: people.find(p => p.uid === s.uid)?.name ?? s.name ?? s.uid, score: s.score, rank: ranks[i] })),
    } } : { personal: {
      today: todayMetrics(replies), rank: rankIndex < 0 || ranks[rankIndex] == null ? null : { rank: ranks[rankIndex]!, total: ranks.filter(r => r != null).length },
      openTasks: input.openTasks ?? 0, pendingSwaps: input.pendingSwaps ?? 0,
    } }),
    decisions: team ? input.decisions : [], incomplete: !input.dailyComplete || input.collectedToday == null || input.cycleCollected == null,
  };
}