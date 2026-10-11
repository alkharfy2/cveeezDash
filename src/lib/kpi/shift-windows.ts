import { resolvedSchedule, type ShiftOverrides } from '../shift-overrides';
import type { ShiftConfig, ShiftName, WeekSchedule } from '../shift-types';
import { businessStartOfDayMsForYmd, businessWeekday, businessHour, businessYmd } from '../tz';
import { nextYmd } from './cycle';
import type { ShiftWindow } from './episodes';

/**
 * A reply sent OUTSIDE her shift is measured like an in-shift one (which counts her current shift only): the part of
 * her LAST shift before the reply during which the message was already waiting. A night message answered before her
 * shift opens, or on her day off, therefore costs nothing; one that sat through the end of her shift costs that tail.
 */
export function lastShiftWait(windowsFor: (ymd: string) => ShiftWindow[], fromMs: number, toMs: number, lookbackDays = 8) {
  // A weekly schedule always has a shift inside 8 days. Windows touching across midnight are one shift.
  const days: string[] = [];
  for (let ymd = businessYmd(toMs), i = 0; i <= lookbackDays; ymd = nextYmd(ymd, -1), i++) days.unshift(ymd);
  const merged: ShiftWindow[] = [];
  for (const w of days.flatMap(windowsFor)) {
    const prev = merged[merged.length - 1];
    if (prev && prev.endMs === w.startMs) prev.endMs = w.endMs;
    else merged.push({ ...w });
  }
  const last = merged.filter(w => w.startMs < toMs).at(-1);
  if (!last) return { ms: 0, firstMs: null };
  const s = Math.max(last.startMs, fromMs), e = Math.min(last.endMs, toMs);
  return e > s ? { ms: e - s, firstMs: s } : { ms: 0, firstMs: null };
}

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
