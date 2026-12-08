import type { Firestore } from 'firebase-admin/firestore';
import { readSanadRuntimeFresh } from '../config';
import { collectBoards, boardsConfigured, linkedinConfigured, indeedConfigured, type BoardsSummary } from './collect-boards';
import { recordSourceRun } from '../ops/source-alerts';

export const BOARDS_RUN_BUDGET_MS = 420_000;
export type BoardsRunResult =
  | { ok: true; skipped: 'disabled' | 'not_a_working_day' | 'busy' }
  | { ok: boolean; ms: number; summary: BoardsSummary };

export async function saveBoardsRunReport(db: Firestore, result: BoardsRunResult, nowMs: number): Promise<void> {
  if ('skipped' in result) return;
  await db.doc('sanad_config/boards_last_run').set({ ...result, atMs: nowMs, dataClass: 'public' });
  for (const site of ['linkedin', 'indeed'] as const) {
    if (!(site === 'linkedin' ? linkedinConfigured() : indeedConfigured())) continue;
    const s = result.summary[site];
    if (s.errors.includes('runtime_disabled')) continue;
    await recordSourceRun({ db }, { source: site, nowMs, ok: s.errors.length === 0, yielded: s.cards });
  }
}

let running = false;
/** Separate free supply job. Manual runs bypass only the Cairo working-day/holiday gate. */
export async function runSanadBoards(opts: { manual?: boolean } = {}): Promise<BoardsRunResult> {
  const startedAt = Date.now();
  if (!boardsConfigured() || !(await readSanadRuntimeFresh()).enabled) return { ok: true, skipped: 'disabled' };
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
    const summary = await collectBoards({ db, nowMs: startedAt, holidays, deadlineMs: startedAt + BOARDS_RUN_BUDGET_MS });
    const result: BoardsRunResult = { ok: Object.values(summary).every(site => site.errors.length === 0), ms: Date.now() - startedAt, summary };
    await saveBoardsRunReport(db, result, startedAt);
    return result;
  } catch (error) {
    for (const site of ['linkedin', 'indeed'] as const) {
      if (site === 'linkedin' ? linkedinConfigured() : indeedConfigured())
        await recordSourceRun({ db }, { source: site, nowMs: startedAt, ok: false, yielded: 0 });
    }
    throw error;
  } finally { running = false; }
}

/** Only public counters cross the admin API boundary. */
export async function readBoardsSupplyStatus(db: Firestore) {
  const [last, runtime] = await Promise.all([
    db.doc('sanad_config/boards_last_run').get(), readSanadRuntimeFresh(process.env, db),
  ]);
  const run = last.data();
  return {
    enabled: boardsConfigured() && runtime.enabled,
    linkedinEnabled: linkedinConfigured() && runtime.enabled, indeedEnabled: indeedConfigured() && runtime.enabled,
    lastRunAtMs: typeof run?.atMs === 'number' ? run.atMs : null,
    summary: (run?.summary ?? null) as BoardsSummary | null,
  };
}
