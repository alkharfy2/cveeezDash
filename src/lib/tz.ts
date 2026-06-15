// Business-timezone helpers. The company operates in Cairo, but Vercel runs
// the server in UTC and a viewer's browser can be on any timezone — so "today"
// boundaries and clock labels must be pinned to Africa/Cairo to stay correct
// for everyone. All functions are pure and run on both server and client.

import type { DayOfWeek } from './shift-types';

export const BUSINESS_TZ = 'Africa/Cairo';

/**
 * Offset (ms) of `tz` from UTC at instant `at` — i.e. wall-clock-as-UTC minus
 * the real instant. Cairo ≈ +2h ⇒ ~+7,200,000. DST-aware via Intl.
 */
function tzOffsetMs(tz: string, at: number): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const parts = dtf.formatToParts(new Date(at)).reduce<Record<string, string>>((acc, p) => {
    if (p.type !== 'literal') acc[p.type] = p.value;
    return acc;
  }, {});
  const asUtc = Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour), Number(parts.minute), Number(parts.second),
  );
  return asUtc - at;
}

/** Epoch ms for the start (00:00) of the current Cairo calendar day. */
export function businessStartOfDayMs(at: number = Date.now()): number {
  const off = tzOffsetMs(BUSINESS_TZ, at);
  // Shift so the UTC fields of `local` equal the Cairo wall clock.
  const local = new Date(at + off);
  const midnightAsUtc = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 0, 0, 0);
  return midnightAsUtc - off;
}

/** "14:30" in Cairo time (24h, Latin digits). Returns '—' for empty/invalid. */
export function formatBusinessTime(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: BUSINESS_TZ, hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(ms));
}

/** "2026-06-15" for the Cairo calendar day containing `ms`. */
export function businessYmd(ms: number = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(ms));
}

/** Epoch ms for 00:00 Cairo of a given "YYYY-MM-DD" calendar date. */
export function businessStartOfDayMsForYmd(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  // Noon UTC is always inside the same Cairo calendar date, so this resolves to
  // that date's Cairo midnight regardless of the ±2/3h offset.
  return businessStartOfDayMs(Date.UTC(y, m - 1, d, 12));
}

/** Cairo weekday ('sunday'…'saturday') for the calendar day containing `ms`. */
export function businessWeekday(ms: number): DayOfWeek {
  return new Intl.DateTimeFormat('en-US', { timeZone: BUSINESS_TZ, weekday: 'long' })
    .format(new Date(ms)).toLowerCase() as DayOfWeek;
}

/** Inclusive list of "YYYY-MM-DD" Cairo dates from `fromYmd` to `toYmd`. */
export function businessYmdRange(fromYmd: string, toYmd: string): string[] {
  const out: string[] = [];
  const cur = new Date(`${fromYmd}T00:00:00Z`);
  const last = new Date(`${toYmd}T00:00:00Z`);
  // Guard against an inverted or pathologically large range.
  let guard = 0;
  while (cur.getTime() <= last.getTime() && guard < 400) {
    out.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
    guard += 1;
  }
  return out;
}
