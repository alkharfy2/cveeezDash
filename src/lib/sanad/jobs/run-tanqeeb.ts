import type { Firestore } from 'firebase-admin/firestore';
import { readSanadRuntimeFresh } from '../config';
import { collectTanqeeb, tanqeebConfigured, type TanqeebSummary } from './collect-tanqeeb';
import { recordSourceRun } from '../ops/source-alerts';
import type { TanqeebWave } from '../sources/tanqeeb';

/** Each wave keeps its own last-run report and source-health record. */
const waveDoc = (wave: TanqeebWave) => wave === 'core' ? 'sanad_config/tanqeeb_last_run' : 'sanad_config/tanqeeb_more_last_run';
const waveSource = (wave: TanqeebWave) => wave === 'core' ? 'tanqeeb' : 'tanqeeb_more';

export const TANQEEB_RUN_BUDGET_MS = 420_000;
export type TanqeebRunResult =
  | { ok: true; skipped: 'disabled' | 'not_a_working_day' | 'busy' }
  | { ok: boolean; ms: number; summary: TanqeebSummary };

export async function saveTanqeebRunReport(db: Firestore, result: TanqeebRunResult, nowMs: number, wave: TanqeebWave = 'core'): Promise<void> {
  if ('skipped' in result) return;
  await db.doc(waveDoc(wave)).set({ ...result, atMs: nowMs, dataClass: 'public' });
  if (!result.summary.errors.includes('runtime_disabled')) await recordSourceRun({ db }, {
    source: waveSource(wave), nowMs, ok: result.ok, yielded: result.summary.cards });
}

let running = false;
/** Separate free supply job. Manual runs bypass only the Cairo working-day/holiday gate. */
export async function runSanadTanqeeb(opts: { manual?: boolean; wave?: TanqeebWave } = {}): Promise<TanqeebRunResult> {
  const wave = opts.wave ?? 'core';
  const startedAt = Date.now();
  if (!tanqeebConfigured() || !(await readSanadRuntimeFresh()).enabled) return { ok: true, skipped: 'disabled' };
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
  if (running) return { ok: true, skipped: 'busy' };
  running = true;
  try {
    const summary = await collectTanqeeb({ db, nowMs: startedAt, holidays, deadlineMs: startedAt + TANQEEB_RUN_BUDGET_MS, wave });
    const result: TanqeebRunResult = { ok: summary.errors.length === 0, ms: Date.now() - startedAt, summary };
    await saveTanqeebRunReport(db, result, startedAt, wave);
    return result;
  } catch (error) {
    await recordSourceRun({ db }, { source: waveSource(wave), nowMs: startedAt, ok: false, yielded: 0 });
    throw error;
  } finally { running = false; }
}

/** Only public counters cross the admin API boundary. */
export async function readTanqeebSupplyStatus(db: Firestore, wave: TanqeebWave = 'core') {
  const [last, runtime] = await Promise.all([
    db.doc(waveDoc(wave)).get(), readSanadRuntimeFresh(process.env, db),
  ]);
  const run = last.data();
  return {
    enabled: tanqeebConfigured() && runtime.enabled,
    lastRunAtMs: typeof run?.atMs === 'number' ? run.atMs : null,
    summary: (run?.summary ?? null) as TanqeebSummary | null,
  };
}
