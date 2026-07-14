// Pure monthly attendance aggregation — the SINGLE source of the office/home quota +
// penalty math. Shared by /api/my-earnings (employee view), the monthly-penalty cron
// (writes the payroll_entries deduction), and the manager attendance page. Pure (only
// tz helpers) so it runs identically on server + client.
//
// Policy (per owner): hybrid gets a home quota = half the month's WORKING days; office_only
// gets quota 0 (any home day is over quota). Working days = month days − Fridays − that
// employee's leave/emergency days. Penalty = penaltyPerDay × max(0, homeDays − quota).
// The "office over quota" count is surfaced as a suggestion for the owner's MANUAL bonus.
import { businessWeekday } from '@/lib/tz';
import type { AttendancePolicy } from '@/lib/types/user';
import type { EmployeeAttendanceStatus } from './employee-checkin';

export const ATTENDANCE_PENALTY_PER_DAY = 200; // جنيه لكل يوم أونلاين فوق النصاب

export interface MonthlyAttendance {
  monthKey: string; // 'YYYY-MM'
  policy: AttendancePolicy;
  monthDays: number;
  fridays: number;
  leaveDays: number; // إجازة متفق عليها + طوارئ
  absentDays: number;
  workingDays: number; // monthDays − fridays − leaveDays
  officeDays: number; // present_offline
  homeDays: number; // present_online
  quota: number; // نصيب أيام البيت المسموح
  overQuota: number; // أيام البيت فوق النصاب
  penalty: number; // = penaltyPerDay × overQuota
  officeOverQuota: number; // أيام المكتب فوق النصاب (مرشّح للمكافأة اليدوية)
}

function daysInMonth(year: number, month1: number): number {
  // month1 is 1-based; Date.UTC(y, month1, 0) → last day of that month.
  return new Date(Date.UTC(year, month1, 0)).getUTCDate();
}

/**
 * Aggregate one employee's month. `statusByYmd` maps 'YYYY-MM-DD' → the day's status
 * (only days with a check-in doc need be present; missing days count as neither).
 */
export function computeMonthlyAttendance(params: {
  monthKey: string; // 'YYYY-MM'
  policy: AttendancePolicy;
  statusByYmd: Record<string, EmployeeAttendanceStatus | undefined>;
  penaltyPerDay?: number;
}): MonthlyAttendance {
  const { monthKey, policy } = params;
  const penaltyPerDay = params.penaltyPerDay ?? ATTENDANCE_PENALTY_PER_DAY;
  const [y, m] = monthKey.split('-').map(Number);
  const totalDays = daysInMonth(y, m);

  let fridays = 0;
  let officeDays = 0;
  let homeDays = 0;
  let leaveDays = 0;
  let absentDays = 0;

  for (let d = 1; d <= totalDays; d++) {
    const ymd = `${monthKey}-${String(d).padStart(2, '0')}`;
    // Weekday from NOON-UTC (always inside the same Cairo calendar date) — avoids the DST
    // spring-forward bug where start-of-day resolves to the previous day (last Friday of April).
    const isFriday = businessWeekday(Date.UTC(y, m - 1, d, 12)) === 'friday';
    if (isFriday) fridays++;
    const st = params.statusByYmd[ymd];
    if (!st) continue;
    if (st === 'present_offline') officeDays++;
    else if (st === 'present_online') homeDays++;
    else if (st === 'leave_planned' || st === 'emergency') leaveDays++;
    else if (st === 'absent') absentDays++;
    // 'pending' / 'late_extended' are transient → ignored in the monthly tally
  }

  const workingDays = Math.max(0, totalDays - fridays - leaveDays);
  const quota = policy === 'office_only' ? 0 : Math.floor(workingDays / 2);
  const overQuota = Math.max(0, homeDays - quota);
  const penalty = penaltyPerDay * overQuota;
  // office_only has no home quota → no "extra office" bonus concept (would otherwise flag
  // the whole month's office days as a bogus bonus candidate).
  const officeOverQuota = policy === 'office_only' ? 0 : Math.max(0, officeDays - quota);

  return {
    monthKey,
    policy,
    monthDays: totalDays,
    fridays,
    leaveDays,
    absentDays,
    workingDays,
    officeDays,
    homeDays,
    quota,
    overQuota,
    penalty,
    officeOverQuota,
  };
}
