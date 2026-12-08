import type { Firestore } from 'firebase-admin/firestore';
import { readSanadRuntimeFresh } from '../config';
import { collectTelegramOcr, telegramOcrConfigured, TELEGRAM_OCR_RUN_BUDGET_MS, type TelegramOcrResult } from './telegram-ocr';
import { recordSourceRun } from '../ops/source-alerts';

export type TelegramOcrRunResult =
  | { ok: true; skipped: 'disabled' | 'not_a_working_day' | 'busy' }
  | ({ ok: boolean; ms: number } & TelegramOcrResult);

export async function saveTelegramOcrRunReport(db: Firestore, result: TelegramOcrRunResult, nowMs: number): Promise<void> {
  if ('skipped' in result) return;
  await db.doc('sanad_config/telegram_ocr_last_run').set({ ...result, atMs: nowMs, dataClass: 'public' });
  if (result.stoppedBy !== 'runtime_disabled') await recordSourceRun({ db }, { source: 'telegram_ocr', nowMs,
    ok: result.ok, yielded: result.summary.postings + result.summary.alreadyStored });
}

let running = false;
/** Manual collection bypasses only the Cairo working-day/holiday gate. */
export async function runSanadTelegramOcr(opts: { manual?: boolean } = {}): Promise<TelegramOcrRunResult> {
  const startedAt = Date.now();
  if (!telegramOcrConfigured() || !(await readSanadRuntimeFresh()).enabled) return { ok: true, skipped: 'disabled' };
  if (running) return { ok: true, skipped: 'busy' };
  running = true;
  try {
    const { getAdminDb } = await import('@/lib/firebase-admin');
    const { readSanadHolidays } = await import('../alloc/config');
    const { warnHolidayCoverage } = await import('./dates');
    const { businessWeekday, businessYmd } = await import('@/lib/tz');
    const db = getAdminDb();
    const holidays = await readSanadHolidays(db);
    warnHolidayCoverage(startedAt);
    if (!opts.manual && (['friday', 'saturday'].includes(businessWeekday(startedAt)) || holidays.has(businessYmd(startedAt)))) {
      return { ok: true, skipped: 'not_a_working_day' };
    }
    const collected = await collectTelegramOcr({ db, nowMs: startedAt, holidays, deadlineMs: startedAt + TELEGRAM_OCR_RUN_BUDGET_MS });
    const result: TelegramOcrRunResult = { ok: collected.summary.errors === 0 && !collected.stoppedBy,
      ms: Date.now() - startedAt, ...collected };
    await saveTelegramOcrRunReport(db, result, startedAt);
    return result;
  } catch (error) {
    try {
      const { getAdminDb } = await import('@/lib/firebase-admin');
      await recordSourceRun({ db: getAdminDb() }, { source: 'telegram_ocr', nowMs: startedAt, ok: false, yielded: 0 });
    } catch { /* preserve the collection error */ }
    throw error;
  } finally { running = false; }
}

export async function readTelegramOcrSupplyStatus(db: Firestore) {
  const [last, runtime] = await Promise.all([
    db.doc('sanad_config/telegram_ocr_last_run').get(), readSanadRuntimeFresh(process.env, db),
  ]);
  const run = last.data();
  return {
    enabled: telegramOcrConfigured() && runtime.enabled,
    lastRunAtMs: typeof run?.atMs === 'number' ? run.atMs : null,
    summary: (run?.summary ?? null) as TelegramOcrResult['summary'] | null,
    stoppedBy: (run?.stoppedBy ?? null) as TelegramOcrResult['stoppedBy'],
  };
}
