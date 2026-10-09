import type { DayOfWeek, ShiftName, WeekSchedule } from './shift-types';
export type ShiftOverrides = Map<string, ShiftName | null>;
export function resolvedSchedule(schedule: WeekSchedule | undefined, uid: string, ymd: string, overrides: ShiftOverrides): WeekSchedule | undefined {
  const key = ymd + '__' + uid;
  if (!overrides.has(key)) return schedule;
  const weekday = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][new Date(ymd + 'T12:00:00Z').getUTCDay()] as DayOfWeek;
  const shift = overrides.get(key);
  return { ...schedule, [weekday]: { morning: shift === 'morning', evening: shift === 'evening', night: shift === 'night' } };
}

export interface ShiftRosterDependencies {
  users: () => Promise<{ uid: string; shiftSchedule?: WeekSchedule }[]>;
  overrides: (ymd: string) => Promise<ShiftOverrides>;
}
export function createShiftRosterResolver(deps: ShiftRosterDependencies) {
  return async (day: DayOfWeek, shift: ShiftName, ymd: string): Promise<string[]> => {
    const [users, overrides] = await Promise.all([deps.users(), deps.overrides(ymd)]);
    return users.filter(user => resolvedSchedule(user.shiftSchedule, user.uid, ymd, overrides)?.[day]?.[shift]).map(user => user.uid);
  };
}

/** Cache reads by date, coalesce concurrent callers, and retry failures. */
export function createShiftOverrideLoader(read: (ymd: string) => Promise<ShiftOverrides>, now = Date.now) {
  const cache = new Map<string, { expires: number; value: Promise<ShiftOverrides> }>();
  return {
    invalidate: () => cache.clear(),
    async load(ymd: string): Promise<ShiftOverrides> {
      const at = now();
      const hit = cache.get(ymd);
      if (hit && hit.expires > at) return hit.value;
      for (const [key, entry] of cache) if (entry.expires <= at) cache.delete(key);
      const entry = { expires: at + 60_000, value: Promise.resolve().then(() => read(ymd)) };
      cache.set(ymd, entry);
      try { return await entry.value; } catch (error) {
        if (cache.get(ymd) === entry) cache.delete(ymd);
        throw error;
      }
    },
  };
}
