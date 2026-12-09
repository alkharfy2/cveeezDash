/**
 * Sanad Phase B — one collection run (Telegram, then JSearch). Shared by the daily cron and the admin's
 * manual «شغّل التجميع دلوقتي» button so both take the same gates, caps and search cache.
 *
 * The search cache is per Cairo day: a second run on the same day re-uses every complete search and costs
 * no JSearch request. Public job data only; it sends nothing to anyone.
 */

/** The whole run must finish well inside cron.sh's 600 s curl limit (review P14). */
export const RUN_BUDGET_MS = 240_000;
import { recordSourceRun } from '../ops/source-alerts';
import { jsearchCaps, jsearchKeys } from '../sources/keyring';

export type SanadRunResult =
  | { ok: true; skipped: 'disabled' | 'not_a_working_day' | 'busy' }
  | { ok: true; ms: number; telegram: unknown; jsearch: unknown }
  | { ok: false; partial: true; error: 'seed_collection_failed'; ms: number; telegram: unknown; jsearch: { error: 'collection_failed' } };

/** Latest completed/partial collection summary, public job counters only; no new collection. */
export async function saveCollectionRunReport(db: import('firebase-admin/firestore').Firestore, result: SanadRunResult, nowMs: number): Promise<void> {
  if ('skipped' in result) return;
  await db.doc('sanad_config/collection_last_run').set({ ...result, atMs: nowMs, dataClass: 'public' });
}

let running = false;

/**
 * `manual` skips only the working-day gate (the owner's test button). The enable flags, the monthly cap, the
 * provider's own quota and the per-day search cache all still apply.
 */
export async function runSanadCollection(opts: { manual?: boolean } = {}): Promise<SanadRunResult> {
  const startedAt = Date.now();
  const { getSanadRuntime } = await import('@/lib/sanad/config');
  const runtime = await getSanadRuntime();
  if (!runtime.enabled || process.env.SANAD_JOBS_COLLECT?.trim().toLowerCase() !== 'true') {
    return { ok: true, skipped: 'disabled' };
  }

  const now = Date.now();
  const { getAdminDb } = await import('@/lib/firebase-admin');
  const { readSanadHolidays } = await import('@/lib/sanad/alloc/config');
  const { warnHolidayCoverage } = await import('@/lib/sanad/jobs/dates');
  const db = getAdminDb();
  const holidays = await readSanadHolidays(db);
  warnHolidayCoverage(now);
  if (!opts.manual) {
    const { businessWeekday, businessYmd } = await import('@/lib/tz');
    const weekday = businessWeekday(now);
    if (weekday === 'friday' || weekday === 'saturday' || holidays.has(businessYmd(now))) {
      return { ok: true, skipped: 'not_a_working_day' };
    }
  }

  // One run per process at a time (a double click, or the button during the cron). The search lease
  // already prevents paying twice; this just avoids two runs racing over the same pairs.
  if (running) return { ok: true, skipped: 'busy' };
  running = true;
  try {
    const { collectSeed, collectTelegram } = await import('@/lib/sanad/jobs/collect');
    const deadlineMs = startedAt + RUN_BUDGET_MS;
    const apiKeys = jsearchKeys(process.env);
    const caps = jsearchCaps(process.env, apiKeys);

    // Telegram first: free, quick, and independent of the paid provider.
    const telegram = await collectTelegram({ db, nowMs: now, deadlineMs, holidays }).catch(async () => {
      await recordSourceRun({ db }, { source: 'telegram', nowMs: now, ok: false, yielded: 0 });
      return { error: 'collection_failed' };
    });
    let jsearch;
    try {
      jsearch = apiKeys.length ? await collectSeed({ db, nowMs: now, apiKeys, caps, deadlineMs, holidays }) : { skipped: 'no_key' };
    } catch {
      const result: SanadRunResult = { ok: false, partial: true, error: 'seed_collection_failed', ms: Date.now() - startedAt, telegram, jsearch: { error: 'collection_failed' } };
      await saveCollectionRunReport(db, result, now);
      return result;
    }
    const result: SanadRunResult = { ok: true, ms: Date.now() - startedAt, telegram, jsearch };
    await saveCollectionRunReport(db, result, now);
    return result;
  } finally {
    running = false;
  }
}
