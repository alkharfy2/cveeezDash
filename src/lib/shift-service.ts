import { getFirestore } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';
import { DEFAULT_SHIFT_CONFIG, type ShiftConfig, type DayOfWeek, type ShiftName, type WeekSchedule } from './shift-types';

const DAYS_BY_INDEX: DayOfWeek[] = [
  'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday',
];

// Cache the shift config in process memory. It's a single settings doc that
// changes very rarely, yet getShiftConfig() is called on every moderator
// heartbeat (and other hot paths) — without this cache that's one read per
// heartbeat per moderator. 5-minute TTL picks up admin edits quickly enough.
let _shiftConfigCache: { value: ShiftConfig; expires: number } | null = null;
const SHIFT_CONFIG_TTL_MS = 5 * 60_000;
// Shorter window for a cached FAILURE, so a real outage suppresses the stampede without keeping the
// defaults in place long after Firestore recovers.
const SHIFT_CONFIG_FAILURE_TTL_MS = 60_000;

export async function getShiftConfig(): Promise<ShiftConfig> {
  if (getApps().length === 0) return DEFAULT_SHIFT_CONFIG;
  if (_shiftConfigCache && _shiftConfigCache.expires > Date.now()) {
    return _shiftConfigCache.value;
  }
  try {
    const db = getFirestore();
    const doc = await db.collection('shift_settings').doc('config').get();
    const value = doc.exists
      ? { ...DEFAULT_SHIFT_CONFIG, ...(doc.data() as Partial<ShiftConfig>) }
      : DEFAULT_SHIFT_CONFIG;
    _shiftConfigCache = { value, expires: Date.now() + SHIFT_CONFIG_TTL_MS };
    return value;
  } catch {
    // Cache the FALLBACK too, briefly. Populating the cache only on success meant that during a
    // Firestore outage — precisely when load must drop — the hottest paths (every heartbeat, every
    // inbound message) went back to hitting Firestore on every single call instead of once per
    // window, each attempt paying the SDK's internal retry backoff before failing.
    _shiftConfigCache = { value: DEFAULT_SHIFT_CONFIG, expires: Date.now() + SHIFT_CONFIG_FAILURE_TTL_MS };
  }
  return DEFAULT_SHIFT_CONFIG;
}

/** Returns the current day-of-week + active shift in the configured timezone */
export function getCurrentShiftSlot(config: ShiftConfig, now: Date = new Date()): {
  day: DayOfWeek;
  hour: number;
  shift: ShiftName | null;
} {
  // Convert to timezone-aware time
  const tzOffsetMinutes = getTzOffsetMinutes(config.timezone, now);
  const local = new Date(now.getTime() + tzOffsetMinutes * 60 * 1000);
  const dayIndex = local.getUTCDay();
  const day = DAYS_BY_INDEX[dayIndex];
  const hour = local.getUTCHours();

  let shift: ShiftName | null = null;
  if (hour >= config.morning.startHour && hour < config.morning.endHour) {
    shift = 'morning';
  } else if (hour >= config.evening.startHour && hour < config.evening.endHour) {
    shift = 'evening';
  } else if (config.night && hour >= config.night.startHour && hour < config.night.endHour) {
    shift = 'night';
  }
  return { day, hour, shift };
}

function getTzOffsetMinutes(timezone: string, date: Date): number {
  // Compute the offset (in minutes) for the given timezone vs UTC at the given date.
  // Uses Intl.DateTimeFormat — bulletproof DST handling.
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    const parts = dtf.formatToParts(date).reduce<Record<string, string>>((acc, p) => {
      if (p.type !== 'literal') acc[p.type] = p.value;
      return acc;
    }, {});
    const utcMillis = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second)
    );
    return Math.round((utcMillis - date.getTime()) / 60000);
  } catch {
    return 0;
  }
}

/** Returns moderator UIDs who are scheduled for the given shift on the given day */
export async function getOnShiftModerators(day: DayOfWeek, shift: ShiftName): Promise<string[]> {
  if (getApps().length === 0) return [];
  try {
    const db = getFirestore();
    const snap = await db.collection('users')
      .where('isActive', '==', true)
      .where('role', '==', 'moderator')
      .get();
    const uids: string[] = [];
    snap.forEach((d) => {
      const schedule = d.data()?.shiftSchedule as WeekSchedule | undefined;
      if (schedule?.[day]?.[shift]) {
        const uid = (d.data().uid as string) || d.id;
        uids.push(uid);
      }
    });
    return uids;
  } catch (err) {
    console.error('[shift] getOnShiftModerators failed', err);
    return [];
  }
}

// The on-shift roster is read on every inbound message (to decide whether the
// conversation's owner is available). getOnShiftModerators scans the users
// collection, so without this cache that is ~26 reads per customer message.
// 60s TTL — a moderator crossing a shift boundary is picked up within a minute.
let _onShiftCache: { key: string; uids: Set<string>; expires: number } | null = null;

/**
 * The set of moderator uids scheduled RIGHT NOW, plus the active shift name
 * (null outside every configured shift).
 */
export async function getOnShiftModeratorSet(): Promise<{ shift: ShiftName | null; uids: Set<string> }> {
  const config = await getShiftConfig();
  const { day, shift } = getCurrentShiftSlot(config);
  if (!shift) return { shift: null, uids: new Set<string>() };

  const key = `${day}:${shift}`;
  if (_onShiftCache && _onShiftCache.key === key && _onShiftCache.expires > Date.now()) {
    return { shift, uids: _onShiftCache.uids };
  }
  const uids = new Set(await getOnShiftModerators(day, shift));
  _onShiftCache = { key, uids, expires: Date.now() + 60_000 };
  return { shift, uids };
}

/** Returns true if any moderator is on shift right now */
export async function hasOnShiftModerator(): Promise<boolean> {
  const config = await getShiftConfig();
  const { day, shift } = getCurrentShiftSlot(config);
  if (!shift) return false;
  const mods = await getOnShiftModerators(day, shift);
  return mods.length > 0;
}
