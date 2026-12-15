import { z } from 'zod';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { businessYmd, businessStartOfDayMsForYmd, businessWeekday, BUSINESS_TZ } from '@/lib/tz';
import { DEFAULT_EG_HOLIDAYS } from '../jobs/dates';
import { sanadLog } from '../redact';

/** deploy/vps/cveeez-dash.cron runs sanad-allocate on every 10-minute mark of the clock. */
export const ALLOC_CRON_EVERY_MIN = 10;
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const cap = (max: number, fallback: number) => z.number().int().min(1).max(max).default(fallback);
const schema = z.object({
  enabled: z.boolean().default(false), includeTest: z.boolean().default(true),
  perVacancy: cap(3, 3), perEmployerRole30d: cap(3, 3), perInbox7d: cap(10, 10),
  perCustomerDaySends: cap(5, 5), perCustomerDayReservations: cap(10, 5),
  reapplyDays: z.number().int().min(60).max(365).default(60),
  runAtLocal: time.default('08:45'), ackDeadlineLocal: time.default('13:00'),
  workStartLocal: time.default('09:00'), workEndLocal: time.default('17:00'),
  updatedBy: z.string().nullable().default(null), updatedAtMs: z.number().finite().nonnegative().nullable().default(null),
}).superRefine((c, ctx) => {
  if (c.workStartLocal >= c.workEndLocal) ctx.addIssue({ code: 'custom', message: 'workStart must precede workEnd' });
  if (c.ackDeadlineLocal < c.workStartLocal || c.ackDeadlineLocal > c.workEndLocal)
    ctx.addIssue({ code: 'custom', message: 'ackDeadline must be inside working hours' });
  const minutes = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
  // The cron and digestYmdFor allocate in [runAt, ackDeadline − 30 min). At least two allocate ticks must land in that
  // window (one may be busy or fail); a window between two ticks would never allocate (08:51 → 09:30).
  const firstTick = Math.ceil(minutes(c.runAtLocal) / ALLOC_CRON_EVERY_MIN) * ALLOC_CRON_EVERY_MIN;
  if (minutes(c.ackDeadlineLocal) - 30 - firstTick <= ALLOC_CRON_EVERY_MIN)
    ctx.addIssue({ code: 'custom', message: `runAt must leave two allocation runs (every ${ALLOC_CRON_EVERY_MIN} minutes) before ackDeadline − 30 minutes` });
});
export type AllocConfig = z.infer<typeof schema>;
export const DEFAULT_ALLOC_CONFIG: AllocConfig = schema.parse({});
export type AllocValidation = { ok: true; config: AllocConfig } | { ok: false; errors: string[] };
export function parseAllocConfig(raw: unknown): AllocValidation {
  try {
    const r = schema.safeParse(raw);
    return r.success ? { ok: true, config: r.data } : { ok: false, errors: r.error.issues.map(e => `${e.path.join('.')}: ${e.message}`) };
  } catch { return { ok: false, errors: ['Invalid allocation config'] }; }
}
export async function readAllocConfig(db: Firestore, tx?: Transaction): Promise<AllocConfig> {
  const ref = db.doc('sanad_config/alloc'), snap = await (tx ? tx.get(ref) : ref.get());
  if (snap.exists) {
    const r = parseAllocConfig(snap.data());
    if (r.ok) return r.config;
    sanadLog.warn('alloc', 'Invalid stored allocation config; using defaults');
  }
  return { ...DEFAULT_ALLOC_CONFIG };
}
export async function saveAllocConfig(db: Firestore, input: unknown, opts: { by: string; nowMs: number }): Promise<AllocValidation> {
  const r = parseAllocConfig(input);
  if (!r.ok) return r;
  if (!opts.by.trim() || !Number.isFinite(opts.nowMs) || opts.nowMs < 0) return { ok: false, errors: ['Invalid update metadata'] };
  const after = { ...r.config, updatedBy: opts.by, updatedAtMs: opts.nowMs }, audit = db.collection('sanad_config_audit').doc();
  return db.runTransaction(async tx => {
    const before = await readAllocConfig(db, tx);
    tx.set(db.doc('sanad_config/alloc'), after);
    tx.create(audit, { doc: 'alloc', by: opts.by, atMs: opts.nowMs, before, after });
    return { ok: true, config: after };
  });
}

export const nextCairoYmd = (ymd: string): string => new Date(Date.parse(`${ymd}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const wallFormatter = new Intl.DateTimeFormat('en-GB', { timeZone: BUSINESS_TZ, year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
/** Resolve a wall clock via Cairo's real offset, including days whose midnight is skipped by DST. */
export function cairoAt(ymd: string, hhmm: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd) || !time.safeParse(hhmm).success) throw new RangeError('Invalid Cairo date/time');
  const target = Date.parse(`${ymd}T${hhmm}:00Z`);
  let instant = businessStartOfDayMsForYmd(ymd) + Number(hhmm.slice(0, 2)) * 3_600_000 + Number(hhmm.slice(3)) * 60_000;
  for (let i = 0; i < 4; i++) {
    const p = Object.fromEntries(wallFormatter.formatToParts(instant).map(v => [v.type, v.value]));
    const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    if (target === wall) return instant;
    instant += target - wall;
  }
  throw new RangeError('Nonexistent Cairo wall time');
}
const defaultHolidays = new Set(DEFAULT_EG_HOLIDAYS);
export const SANAD_HOLIDAYS_DOC = 'sanad_config/holidays';
/**
 * Egyptian public holidays as owner config: `sanad_config/holidays { dates: ['YYYY-MM-DD', …] }` replaces the
 * built-in list (the government moves holidays every year). Missing, empty or unreadable → the built-in list.
 */
export async function readSanadHolidays(db: Firestore): Promise<ReadonlySet<string>> {
  try {
    const dates = (await db.doc(SANAD_HOLIDAYS_DOC).get()).data()?.dates;
    const valid = Array.isArray(dates) ? dates.filter((d): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) : [];
    return valid.length ? new Set(valid) : defaultHolidays;
  } catch {
    sanadLog.warn('alloc:config', 'holidays unreadable — built-in list');
    return defaultHolidays;
  }
}
export function isWorkingDay(ymd: string, holidays: ReadonlySet<string> = defaultHolidays): boolean {
  const weekday = businessWeekday(businessStartOfDayMsForYmd(ymd) + 12 * 3_600_000);
  return weekday !== 'friday' && weekday !== 'saturday' && !holidays.has(ymd);
}
export function nextWorkingYmd(ymd: string, holidays: ReadonlySet<string> = defaultHolidays): string {
  let next = nextCairoYmd(ymd);
  for (let i = 0; i < 3660; i++, next = nextCairoYmd(next)) if (isWorkingDay(next, holidays)) return next;
  throw new RangeError('No working date within ten years');
}
export function inWorkingHours(nowMs: number, config: AllocConfig, holidays?: ReadonlySet<string>): boolean {
  const ymd = businessYmd(nowMs);
  return isWorkingDay(ymd, holidays) && nowMs >= cairoAt(ymd, config.workStartLocal) && nowMs < cairoAt(ymd, config.workEndLocal);
}
export function digestYmdFor(nowMs: number, config: AllocConfig, holidays?: ReadonlySet<string>): string {
  const ymd = businessYmd(nowMs);
  return isWorkingDay(ymd, holidays) && nowMs < cairoAt(ymd, config.ackDeadlineLocal) - 30 * 60_000 ? ymd : nextWorkingYmd(ymd, holidays);
}
