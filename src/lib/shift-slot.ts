import type { DayOfWeek, ShiftConfig, ShiftName } from './shift-types';

const DAYS: DayOfWeek[] = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
// One formatter per timezone, reused: a new Intl.DateTimeFormat per heartbeat leaks ICU memory (see tz.ts).
const formatters = new Map<string, Intl.DateTimeFormat>();
function slotFormatter(timeZone: string) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit' });
    formatters.set(timeZone, f);
  }
  return f;
}
/** The date belongs to the start of the shift, including overnight shifts. */
export function getCurrentShiftSlot(config: ShiftConfig, now = new Date()) {
  const parts = slotFormatter(config.timezone).formatToParts(now);
  const value = (name: string) => parts.find(p => p.type === name)!.value;
  const hour = Number(value('hour'));
  let ymd = value('year') + '-' + value('month') + '-' + value('day');
  const localDay = new Date(ymd + 'T12:00:00Z');
  let shift: ShiftName | null = null;
  for (const name of ['morning', 'evening', 'night'] as ShiftName[]) {
    const bounds = config[name];
    const overnight = bounds.endHour < bounds.startHour;
    if (overnight ? hour >= bounds.startHour || hour < bounds.endHour : hour >= bounds.startHour && hour < bounds.endHour) {
      shift = name;
      if (overnight && hour < bounds.endHour) {
        localDay.setUTCDate(localDay.getUTCDate() - 1);
        ymd = localDay.toISOString().slice(0, 10);
      }
      break;
    }
  }
  return { day: DAYS[localDay.getUTCDay()], hour, shift, ymd };
}
