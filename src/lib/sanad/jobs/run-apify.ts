import type { Firestore } from 'firebase-admin/firestore';
import { readSanadRuntimeFresh } from '../config';
import { apifyCaps, apifyConfigured, collectApify, type ApifySummary } from './collect-apify';
import { periodKey } from '../budget/ledger';
import { recordSourceRun } from '../ops/source-alerts';
import { apifyTokens } from '../sources/keyring';

// 420 s like Tanqeeb (cron curl allows 600 s): 240 s ran only ~11 of the queries (Dec 9 live run).
export const APIFY_RUN_BUDGET_MS = 420_000;

export type ApifyRunResult =
  | { ok: true; skipped: 'disabled' | 'not_a_working_day' | 'busy' }
  | { ok: boolean; ms: number; summary: ApifySummary };

export async function saveApifyRunReport(db: Firestore, result: ApifyRunResult, nowMs: number): Promise<void> {
  if ('skipped' in result) return;
  await db.doc('sanad_config/apify_last_run').set({ ...result, atMs: nowMs, dataClass: 'public' });
  for (const site of ['wuzzuf', 'bayt'] as const) {
    const queries = result.summary.perQuery.filter(q => q.site === site);
    if (!queries.length) continue;
    await recordSourceRun({ db }, { source: `apify:${site}`, nowMs,
      ok: queries.every(q => !q.error), yielded: queries.reduce((sum, q) => sum + q.items, 0) });
  }
  if (!result.ok && !result.summary.perQuery.length) await recordSourceRun({ db }, {
    source: 'apify', nowMs, ok: false, yielded: 0 });
}

let running = false;

/** Separate paid supply job; manual bypasses only the Cairo working-day gate. */
export async function runSanadApify(opts: { manual?: boolean } = {}): Promise<ApifyRunResult> {
  const startedAt = Date.now();
  if (!apifyConfigured()) return { ok: true, skipped: 'disabled' };
  if (!(await readSanadRuntimeFresh()).enabled) return { ok: true, skipped: 'disabled' };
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
    const summary = await collectApify({ db, nowMs: startedAt, holidays, caps: apifyCaps(),
      deadlineMs: startedAt + APIFY_RUN_BUDGET_MS });
    const result: ApifyRunResult = { ok: summary.errors.length === 0, ms: Date.now() - startedAt, summary };
    await saveApifyRunReport(db, result, startedAt);
    return result;
  } catch (error) {
    await recordSourceRun({ db }, { source: 'apify', nowMs: startedAt, ok: false, yielded: 0 });
    throw error;
  } finally {
    running = false;
  }
}

/** Admin-only public counters. Credentials never cross the API boundary. */
export async function readApifySupplyStatus(db: Firestore, nowMs: number) {
  const caps = apifyCaps();
  const [last, ledger, runtime] = await Promise.all([
    db.doc('sanad_config/apify_last_run').get(),
    db.doc(`sanad_budget/apify_${periodKey(nowMs, caps.anchorDay)}`).get(),
    readSanadRuntimeFresh(process.env, db),
  ]);
  const run = last.data();
  const money = ledger.data();
  return {
    enabled: apifyConfigured() && runtime.enabled,
    tokens: apifyTokens(process.env).length,
    lastRunAtMs: typeof run?.atMs === 'number' ? run.atMs : null,
    newPostings: typeof run?.summary?.newPostings === 'number' ? run.summary.newPostings : 0,
    spentMicroUsd: typeof money?.spent === 'number' ? money.spent : 0,
    capMicroUsd: caps.total,
  };
}
