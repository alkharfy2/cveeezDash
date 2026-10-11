// Business-timezone helpers. The company operates in Cairo, but Vercel runs
// the server in UTC and a viewer's browser can be on any timezone — so "today"
// boundaries and clock labels must be pinned to Africa/Cairo to stay correct
// for everyone. All functions are pure and run on both server and client.

import type { DayOfWeek } from './shift-types';

export const BUSINESS_TZ = 'Africa/Cairo';
const DAY_MS = 24 * 60 * 60_000;
const businessDateFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: BUSINESS_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
});
// Date boundaries never depend on the caller's milliseconds. A bounded memo
// also keeps resolving a DST boundary from repeating on every dashboard poll.
const dayStarts = new Map<number, number>();

// ⚠️ Formatters are built ONCE and reused. A `new Intl.DateTimeFormat` per call allocates ICU memory the GC does
// not see: measured 400k calls → RSS 50 MB → 5.4 GB with a 100 MB heap (and 35 s of CPU). The shift/KPI loops call
// these helpers thousands of times a minute, so on the VPS the container was OOM-killed 22× on Oct 10.
const offsetFormatters = new Map<string, Intl.DateTimeFormat>();
const timeFormatter = new Intl.DateTimeFormat('en-GB', { timeZone: BUSINESS_TZ, hour: '2-digit', minute: '2-digit', hour12: false });
const ymdFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const hourFormatter = new Intl.DateTimeFormat('en-US', { timeZone: BUSINESS_TZ, hour: '2-digit', hourCycle: 'h23' });
const weekdayFormatter = new Intl.DateTimeFormat('en-US', { timeZone: BUSINESS_TZ, weekday: 'long' });

/**
 * Offset (ms) of `tz` from UTC at instant `at` — i.e. wall-clock-as-UTC minus
 * the real instant. Cairo ≈ +2h ⇒ ~+7,200,000. DST-aware via Intl.
 */
function tzOffsetMs(tz: string, at: number): number {
  let dtf = offsetFormatters.get(tz);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    offsetFormatters.set(tz, dtf);
  }
  const parts = dtf.formatToParts(new Date(at)).reduce<Record<string, string>>((acc, p) => {
    if (p.type !== 'literal') acc[p.type] = p.value;
    return acc;
  }, {});
  const asUtc = Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour), Number(parts.minute), Number(parts.second),
  );
  // Intl's seconds formatter drops milliseconds. Subtracting the unrounded
  // input accidentally made the offset, and therefore midnight, vary per call.
  return asUtc - Math.floor(at / 1000) * 1000;
}

function wallDateUtc(at: number): number {
  const parts = businessDateFormatter.formatToParts(new Date(at))
    .reduce<Record<string, string>>((values, part) => {
      if (part.type !== 'literal') values[part.type] = part.value;
      return values;
    }, {});
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
}

function startOfBusinessDate(midnightAsUtc: number): number {
  if (!Number.isFinite(midnightAsUtc)) throw new RangeError('Invalid time value');
  const cached = dayStarts.get(midnightAsUtc);
  if (cached !== undefined) return cached;
  // Cairo's calendar dates advance monotonically, including the fall rollback
  // (23:00 repeats on the previous day). Search the actual date boundary rather
  // than assuming the offset at noon also applies to midnight. On the spring
  // transition there is no 00:00: the calendar date starts at 01:00 instead.
  let before = midnightAsUtc - DAY_MS;
  let after = midnightAsUtc + DAY_MS;
  while (after - before > 1) {
    const middle = Math.floor(before + (after - before) / 2);
    if (wallDateUtc(middle) >= midnightAsUtc) after = middle;
    else before = middle;
  }
  dayStarts.set(midnightAsUtc, after);
  if (dayStarts.size > 128) dayStarts.delete(dayStarts.keys().next().value!);
  return after;
}

/** Earliest instant in the current Cairo calendar day (01:00 if DST skips 00:00). */
export function businessStartOfDayMs(at: number = Date.now()): number {
  const off = tzOffsetMs(BUSINESS_TZ, at);
  // Shift so the UTC fields of `local` equal the Cairo wall clock.
  const local = new Date(at + off);
  const midnightAsUtc = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 0, 0, 0);
  return startOfBusinessDate(midnightAsUtc);
}

/** "14:30" in Cairo time (24h, Latin digits). Returns '—' for empty/invalid. */
export function formatBusinessTime(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return '—';
  return timeFormatter.format(new Date(ms));
}

/** "2026-06-15" for the Cairo calendar day containing `ms`. */
export function businessYmd(ms: number = Date.now()): string {
  return ymdFormatter.format(new Date(ms));
}

/** Earliest instant in a given Cairo "YYYY-MM-DD" calendar date. */
export function businessStartOfDayMsForYmd(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return startOfBusinessDate(Date.UTC(y, m - 1, d));
}

/** Cairo wall-clock hour (0–23) at `ms`. DST-aware. */
export function businessHour(ms: number = Date.now()): number {
  return Number(hourFormatter.format(new Date(ms))) % 24;
}

/** Cairo weekday ('sunday'…'saturday') for the calendar day containing `ms`. */
export function businessWeekday(ms: number): DayOfWeek {
  return weekdayFormatter.format(new Date(ms)).toLowerCase() as DayOfWeek;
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
