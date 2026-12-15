import { z } from 'zod';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { sanadLog } from '../redact';
import { businessYmd } from '@/lib/tz';
import { cairoAt, isWorkingDay, nextWorkingYmd, readSanadHolidays } from '../alloc/config';

const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const schema = z.object({
  enabled: z.boolean().default(false), testScope: z.boolean().default(true),
  sendEnabled: z.boolean().default(false),
  autopilotEnabled: z.boolean().default(false),
  statusPageEnabled: z.boolean().default(false),
  minGapMinutes: z.number().int().min(8).max(25).default(8),
  maxGapMinutes: z.number().int().min(8).max(25).default(25),
  maxPerRun: z.number().int().min(1).max(20).default(20),
  // P1-2 (external audit): an explicit, conservative per-subscriber cap on SUCCESSFUL sends per
  // Cairo day — far below Gmail's own 500/day account limit, because the sending account is the
  // customer's personal Gmail and its reputation is the asset at risk.
  maxSendsPerDay: z.number().int().min(1).max(50).default(5),
  digestAtLocal: time.default('09:00'), summaryAtLocal: time.default('19:00'), summaryUntilLocal: time.default('21:00'),
  maxItems: z.number().int().min(1).max(10).default(10),
  updatedBy: z.string().nullable().default(null),
  updatedAtMs: z.number().finite().nonnegative().nullable().default(null),
}).refine(c => c.minGapMinutes <= c.maxGapMinutes, { message: 'minGap must not exceed maxGap' })
  .refine(c => c.summaryAtLocal < c.summaryUntilLocal, { message: 'summaryAt must precede summaryUntil' });
export const DAILY_SWITCHES = ['enabled', 'sendEnabled', 'autopilotEnabled', 'statusPageEnabled', 'testScope'] as const;
export type DailySwitch = typeof DAILY_SWITCHES[number];
export type DailyConfig = z.infer<typeof schema>;
export const DEFAULT_DAILY_CONFIG = schema.parse({});
/** The next scheduled list, strictly after now, using the digest's Cairo calendar and holidays. */
export function nextDigestAt(nowMs: number, config: Pick<DailyConfig, 'digestAtLocal'>,
  holidays?: ReadonlySet<string>): number {
  const today = businessYmd(nowMs);
  if (isWorkingDay(today, holidays)) {
    const atMs = cairoAt(today, config.digestAtLocal);
    if (atMs > nowMs) return atMs;
  }
  return cairoAt(nextWorkingYmd(today, holidays), config.digestAtLocal);
}
export async function readNextDigestAt(db: Firestore, nowMs: number): Promise<number> {
  const [{ config, valid }, holidays] = await Promise.all([readDailyConfigWithStatus(db), readSanadHolidays(db)]);
  if (!valid) throw new Error('Invalid daily schedule');
  return nextDigestAt(nowMs, config, holidays);
}
/** The time this customer's next list can really arrive: none while daily lists are off; if today's
 * allocation already ran without them (e.g. master approved after the snapshot), the next working day. */
export async function readNextListAt(db: Firestore, nowMs: number,
  opts: { reservedOn: (ymd: string) => Promise<boolean> }): Promise<number | null> {
  const [{ config, valid }, holidays] = await Promise.all([readDailyConfigWithStatus(db), readSanadHolidays(db)]);
  if (!valid) throw new Error('Invalid daily schedule');
  if (!config.enabled) return null;
  const next = nextDigestAt(nowMs, config, holidays), ymd = businessYmd(next);
  if (ymd !== businessYmd(nowMs) || !(await db.doc(`sanad_alloc_runs/${ymd}`).get()).exists || await opts.reservedOn(ymd)) return next;
  return cairoAt(nextWorkingYmd(ymd, holidays), config.digestAtLocal);
}
export type DailyValidation = { ok: true; config: DailyConfig } | { ok: false; errors: string[] };
export function parseDailyConfig(raw: unknown): DailyValidation {
  const parsed = schema.safeParse(raw);
  return parsed.success ? { ok: true, config: parsed.data }
    : { ok: false, errors: parsed.error.issues.map(e => `${e.path.join('.')}: ${e.message}`) };
}
/** Missing settings use valid disabled defaults; malformed stored settings fail closed. */
export async function readDailyConfigWithStatus(db: Firestore, tx?: Transaction): Promise<{ valid: boolean; config: DailyConfig }> {
  const ref = db.doc('sanad_config/daily'), snap = await (tx ? tx.get(ref) : ref.get());
  if (snap.exists) {
    const parsed = parseDailyConfig(snap.data());
    if (parsed.ok) return { valid: true, config: parsed.config };
    sanadLog.warn('daily', 'Invalid stored daily config; using defaults');
    return { valid: false, config: { ...DEFAULT_DAILY_CONFIG } };
  }
  return { valid: true, config: { ...DEFAULT_DAILY_CONFIG } };
}
export async function readDailyConfig(db: Firestore, tx?: Transaction): Promise<DailyConfig> {
  return (await readDailyConfigWithStatus(db, tx)).config;
}
/** Admin settings only; a single-switch patch merges inside the audited transaction. */
export async function saveDailyConfig(db: Firestore, input: unknown, opts: { by: string; nowMs: number; onlySwitch?: DailySwitch }): Promise<DailyValidation> {
  const result = parseDailyConfig(input);
  if (!result.ok) return result;
  if (!opts.by.trim() || !Number.isFinite(opts.nowMs) || opts.nowMs < 0) return { ok: false, errors: ['Invalid update metadata'] };
  const audit = db.collection('sanad_config_audit').doc();
  return db.runTransaction(async tx => {
    const before = await readDailyConfig(db, tx);
    const after = { ...(opts.onlySwitch ? { ...before, [opts.onlySwitch]: result.config[opts.onlySwitch] } : result.config),
      updatedBy: opts.by, updatedAtMs: opts.nowMs };
    tx.set(db.doc('sanad_config/daily'), after);
    tx.create(audit, { doc: 'daily', by: opts.by, atMs: opts.nowMs, before, after });
    return { ok: true, config: after };
  });
}
