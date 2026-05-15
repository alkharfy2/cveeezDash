import type { ShiftConfig, ShiftName, WeekSchedule, DayOfWeek } from './shift-types';

const DAYS_BY_INDEX: DayOfWeek[] = [
  'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday',
];

/**
 * Maximum gap between consecutive activities that still counts as "actively
 * online" — anything bigger is treated as a break.
 */
const ACTIVE_GAP_MS = 3 * 60_000;

export interface ActivityRow {
  type: string;
  userId: string;
  createdAtMs: number;
  entityType?: string;
}

export interface ShiftBucket {
  shift: ShiftName;
  startMs: number;
  endMs: number;
  scheduled: boolean;
}

export interface DailyAttendance {
  uid: string;
  date: string;            // YYYY-MM-DD
  shifts: Array<{
    shift: ShiftName;
    scheduled: boolean;
    scheduledMinutes: number;
    activeMinutes: number;
    adherencePercent: number;
    firstActivityMs: number | null;
    lastActivityMs: number | null;
    conversationsOpened: number;
    repliesSent: number;
    aiObserved: number;
  }>;
  totals: {
    activeMinutes: number;
    repliesSent: number;
    conversationsOpened: number;
    aiObserved: number;
  };
}

function ymd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Builds the three shift buckets (morning/evening/night) for a given calendar
 * date. Hours are interpreted in the config timezone but we keep buckets in
 * local milliseconds for simple comparison vs. activity timestamps.
 *
 * NOTE: timezone is approximated as the user's local TZ. Mismatches between
 * config.timezone and the browser TZ produce slight drift — acceptable for
 * the wallboard, which is monitoring not payroll.
 */
export function buildShiftBuckets(date: Date, config: ShiftConfig, schedule?: WeekSchedule): ShiftBucket[] {
  const day = DAYS_BY_INDEX[date.getDay()];
  const dayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

  const buckets: ShiftBucket[] = [];

  const add = (shift: ShiftName, startHour: number, endHour: number) => {
    buckets.push({
      shift,
      startMs: dayStart + startHour * 3_600_000,
      endMs: dayStart + endHour * 3_600_000,
      scheduled: !!schedule?.[day]?.[shift],
    });
  };

  add('morning', config.morning.startHour, config.morning.endHour);
  add('evening', config.evening.startHour, config.evening.endHour);
  if (config.night) {
    add('night', config.night.startHour, config.night.endHour);
  }

  return buckets;
}

/**
 * Computes active minutes from a sorted-by-time list of activity timestamps.
 * "Active" = the union of windows [t_i - gap, t_i] where consecutive gaps
 * stay under ACTIVE_GAP_MS. Each isolated event contributes a small slice
 * (1 minute) so a single reply still registers.
 */
function activeMinutesFromTimestamps(timestampsMs: number[]): number {
  if (timestampsMs.length === 0) return 0;
  const sorted = [...timestampsMs].sort((a, b) => a - b);
  let totalMs = 0;
  let windowStart = sorted[0];
  let windowEnd = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    const t = sorted[i];
    if (t - windowEnd <= ACTIVE_GAP_MS) {
      windowEnd = t;
    } else {
      totalMs += Math.max(60_000, windowEnd - windowStart);
      windowStart = t;
      windowEnd = t;
    }
  }
  totalMs += Math.max(60_000, windowEnd - windowStart);
  return Math.round(totalMs / 60_000);
}

export function computeDailyAttendance(params: {
  uid: string;
  date: Date;
  activities: ActivityRow[];
  config: ShiftConfig;
  schedule?: WeekSchedule;
}): DailyAttendance {
  const { uid, date, activities, config, schedule } = params;
  const buckets = buildShiftBuckets(date, config, schedule);
  const userActivities = activities.filter((a) => a.userId === uid);

  const shifts = buckets.map((b) => {
    const inBucket = userActivities.filter((a) => a.createdAtMs >= b.startMs && a.createdAtMs < b.endMs);
    const timestamps = inBucket.map((a) => a.createdAtMs);
    const activeMinutes = activeMinutesFromTimestamps(timestamps);
    const scheduledMinutes = Math.round((b.endMs - b.startMs) / 60_000);
    return {
      shift: b.shift,
      scheduled: b.scheduled,
      scheduledMinutes,
      activeMinutes,
      adherencePercent: scheduledMinutes > 0 ? Math.min(100, Math.round((activeMinutes / scheduledMinutes) * 100)) : 0,
      firstActivityMs: timestamps.length ? Math.min(...timestamps) : null,
      lastActivityMs: timestamps.length ? Math.max(...timestamps) : null,
      conversationsOpened: inBucket.filter((a) => a.type === 'conversation_opened').length,
      repliesSent: inBucket.filter((a) => a.type === 'moderator_reply_sent').length,
      aiObserved: inBucket.filter((a) => a.type === 'ai_reply_observed').length,
    };
  });

  const totals = {
    activeMinutes: shifts.reduce((s, x) => s + x.activeMinutes, 0),
    repliesSent: shifts.reduce((s, x) => s + x.repliesSent, 0),
    conversationsOpened: shifts.reduce((s, x) => s + x.conversationsOpened, 0),
    aiObserved: shifts.reduce((s, x) => s + x.aiObserved, 0),
  };

  return { uid, date: ymd(date), shifts, totals };
}

export function eachDayInRange(start: Date, end: Date): Date[] {
  const days: Date[] = [];
  const cur = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const last = new Date(end.getFullYear(), end.getMonth(), end.getDate());
  while (cur.getTime() <= last.getTime()) {
    days.push(new Date(cur));
    cur.setDate(cur.getDate() + 1);
  }
  return days;
}
