import type { ShiftConfig, ShiftName, WeekSchedule, DayOfWeek } from './shift-types';

const DAYS_BY_INDEX: DayOfWeek[] = [
  'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday',
];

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
