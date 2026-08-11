// Per-day attendance reconstruction: classifies each moderator's day as
// present / partial / absent / off from their engagement activity vs. their
// scheduled shifts. Pure + Admin-SDK-free so it's shared by the API route and
// the daily cron.
//
// Timezone: shift windows are built in ABSOLUTE Cairo epoch (the caller passes
// the Cairo day-start ms + weekday), so this is correct on a UTC server —
// unlike attendance-compute.ts, which buckets in the process's local TZ.
//
// ACCURACY: this is reconstructed from work events, NOT a biometric clock-in.
// "absent" means "no recorded activity during a scheduled shift" — a logging
// outage can therefore look like absence. That's why days are archived durably
// and admins can override a status. Treat it as a strong signal, not proof.
import type { ShiftConfig, ShiftName, DayOfWeek, WeekSchedule } from './shift-types';
import type { ActivityRow } from './attendance-compute';

export type AttendanceStatus = 'present' | 'partial' | 'absent' | 'off';

/** Adherence (active/scheduled %) at/above which a scheduled day counts present. */
export const PRESENT_MIN_ADHERENCE = 60;

const HOUR_MS = 3_600_000;
// Max gap between consecutive events still counted as continuously "active".
const ACTIVE_GAP_MS = 3 * 60_000;

export interface ModeratorRef {
  uid: string;
  name: string;
  role: string;
  shiftSchedule?: WeekSchedule;
}

export interface DayPosition { dayStartMs: number; weekday: DayOfWeek }

export interface DayRosterRow {
  uid: string;
  name: string;
  role: string;
  status: AttendanceStatus;
  scheduledMinutes: number;
  activeMinutes: number;
  adherence: number;          // 0..100, 0 when not scheduled
  replies: number;
  conversations: number;
  firstSeenMs: number | null; // first activity of the day (raw, un-bucketed)
  lastSeenMs: number | null;
  scheduledShifts: ShiftName[];
  // Filled by the API layer when an admin has overridden the computed status.
  override?: { status: AttendanceStatus; note?: string; byName?: string; atMs?: number } | null;
}

export interface RangeRow {
  uid: string;
  name: string;
  role: string;
  scheduledMinutes: number;
  activeMinutes: number;
  adherence: number;
  replies: number;
  conversations: number;
  daysScheduled: number;
  daysPresent: number;   // present or partial on a scheduled day
  daysAbsent: number;    // scheduled but zero activity
}

export function classifyStatus(scheduledMinutes: number, activeMinutes: number): AttendanceStatus {
  if (scheduledMinutes <= 0) return 'off';
  if (activeMinutes <= 0) return 'absent';
  const adherence = (activeMinutes / scheduledMinutes) * 100;
  return adherence >= PRESENT_MIN_ADHERENCE ? 'present' : 'partial';
}

interface ShiftWindow { shift: ShiftName; startMs: number; endMs: number }

function shiftWindows(dayStartMs: number, config: ShiftConfig): ShiftWindow[] {
  const out: ShiftWindow[] = [
    { shift: 'morning', startMs: dayStartMs + config.morning.startHour * HOUR_MS, endMs: dayStartMs + config.morning.endHour * HOUR_MS },
    { shift: 'evening', startMs: dayStartMs + config.evening.startHour * HOUR_MS, endMs: dayStartMs + config.evening.endHour * HOUR_MS },
  ];
  if (config.night) {
    out.push({ shift: 'night', startMs: dayStartMs + config.night.startHour * HOUR_MS, endMs: dayStartMs + config.night.endHour * HOUR_MS });
  }
  return out;
}

/**
 * Active minutes from a list of event timestamps (union of ≤gap windows).
 *
 * Exported because the attendance day-doc backfill needs the SAME definition of
 * "actively working" that this page shows. A second copy would mean the wallboard
 * and the payroll disagree about the same afternoon.
 */
export function activeMinutesFrom(timestamps: number[]): number {
  if (timestamps.length === 0) return 0;
  const s = [...timestamps].sort((a, b) => a - b);
  let total = 0, windowStart = s[0], windowEnd = s[0];
  for (let i = 1; i < s.length; i++) {
    if (s[i] - windowEnd <= ACTIVE_GAP_MS) {
      windowEnd = s[i];
    } else {
      total += Math.max(60_000, windowEnd - windowStart);
      windowStart = s[i];
      windowEnd = s[i];
    }
  }
  total += Math.max(60_000, windowEnd - windowStart);
  return Math.round(total / 60_000);
}

function computeDay(
  m: ModeratorRef,
  pos: DayPosition,
  activities: ActivityRow[],
  config: ShiftConfig,
): DayRosterRow {
  const windows = shiftWindows(pos.dayStartMs, config);
  const mine = activities.filter((a) => a.userId === m.uid);

  let scheduledMinutes = 0, activeMinutes = 0, replies = 0, conversations = 0;
  const scheduledShifts: ShiftName[] = [];

  for (const w of windows) {
    if (!m.shiftSchedule?.[pos.weekday]?.[w.shift]) continue;
    scheduledShifts.push(w.shift);
    scheduledMinutes += Math.round((w.endMs - w.startMs) / 60_000);
    const inWin = mine.filter((a) => a.createdAtMs >= w.startMs && a.createdAtMs < w.endMs);
    activeMinutes += activeMinutesFrom(inWin.map((a) => a.createdAtMs));
    replies += inWin.filter((a) => a.type === 'moderator_reply_sent').length;
    conversations += inWin.filter((a) => a.type === 'conversation_opened').length;
  }

  const dayEndMs = pos.dayStartMs + 24 * HOUR_MS;
  const dayTs = mine.map((a) => a.createdAtMs).filter((t) => t >= pos.dayStartMs && t < dayEndMs);

  return {
    uid: m.uid,
    name: m.name,
    role: m.role,
    status: classifyStatus(scheduledMinutes, activeMinutes),
    scheduledMinutes,
    activeMinutes,
    adherence: scheduledMinutes > 0 ? Math.min(100, Math.round((activeMinutes / scheduledMinutes) * 100)) : 0,
    replies,
    conversations,
    firstSeenMs: dayTs.length ? Math.min(...dayTs) : null,
    lastSeenMs: dayTs.length ? Math.max(...dayTs) : null,
    scheduledShifts,
    override: null,
  };
}

/** Present/absent roster for a single Cairo calendar day. */
export function buildDayRoster(params: {
  moderators: ModeratorRef[];
  activities: ActivityRow[];
  config: ShiftConfig;
  position: DayPosition;
}): DayRosterRow[] {
  return params.moderators.map((m) => computeDay(m, params.position, params.activities, params.config));
}

/** Aggregate present/active/adherence across a set of Cairo days, per moderator. */
export function buildRangeAggregate(params: {
  moderators: ModeratorRef[];
  activities: ActivityRow[];
  config: ShiftConfig;
  positions: DayPosition[];
}): RangeRow[] {
  const { moderators, activities, config, positions } = params;
  return moderators.map((m) => {
    let scheduledMinutes = 0, activeMinutes = 0, replies = 0, conversations = 0;
    let daysScheduled = 0, daysPresent = 0, daysAbsent = 0;
    for (const pos of positions) {
      const day = computeDay(m, pos, activities, config);
      if (day.scheduledMinutes > 0) {
        daysScheduled += 1;
        if (day.activeMinutes > 0) daysPresent += 1; else daysAbsent += 1;
      }
      scheduledMinutes += day.scheduledMinutes;
      activeMinutes += day.activeMinutes;
      replies += day.replies;
      conversations += day.conversations;
    }
    return {
      uid: m.uid, name: m.name, role: m.role,
      scheduledMinutes, activeMinutes,
      adherence: scheduledMinutes > 0 ? Math.min(100, Math.round((activeMinutes / scheduledMinutes) * 100)) : 0,
      replies, conversations,
      daysScheduled, daysPresent, daysAbsent,
    };
  });
}

export function summarizeRoster(rows: DayRosterRow[]) {
  const eff = (r: DayRosterRow): AttendanceStatus => r.override?.status ?? r.status;
  return {
    scheduled: rows.filter((r) => eff(r) !== 'off').length,
    present: rows.filter((r) => eff(r) === 'present').length,
    partial: rows.filter((r) => eff(r) === 'partial').length,
    absent: rows.filter((r) => eff(r) === 'absent').length,
    off: rows.filter((r) => eff(r) === 'off').length,
  };
}
