import { resolvedSchedule, type ShiftOverrides } from '../shift-overrides';
import type { ShiftConfig, ShiftName, WeekSchedule } from '../shift-types';
import { businessStartOfDayMsForYmd, businessWeekday, businessHour } from '../tz';
import { nextYmd } from './cycle';
import type { ShiftWindow } from './episodes';

export function shiftWindows(config: ShiftConfig, schedule: WeekSchedule | undefined, uid: string, ymd: string, overrides: ShiftOverrides): ShiftWindow[] {
  const start = businessStartOfDayMsForYmd(ymd), end = businessStartOfDayMsForYmd(nextYmd(ymd));
  const out: ShiftWindow[] = [];
  // Enumerate real hours, including the repeated DST hour. Supports overnight shifts.
  for (let t = start; t < end; t += 3600000) {
    const h = businessHour(t);
    for (const name of ['morning', 'evening', 'night'] as ShiftName[]) {
      const c = config[name];
      const overnight = c.endHour < c.startHour;
      const day = overnight && h < c.endHour ? nextYmd(ymd, -1) : ymd;
      if (!resolvedSchedule(schedule, uid, day, overrides)?.[businessWeekday(businessStartOfDayMsForYmd(day))]?.[name]) {
        continue;
      }
      if (overnight ? (h >= c.startHour || h < c.endHour) : (h >= c.startHour && h < c.endHour)) {
        const last = out[out.length - 1];
        if (last?.endMs === t) {
          last.endMs = Math.min(end, t + 3600000);
        }
        else {
          out.push({ startMs: t, endMs: Math.min(end, t + 3600000) });
        }
        break;
      }
    }
  }
  return out;
}
