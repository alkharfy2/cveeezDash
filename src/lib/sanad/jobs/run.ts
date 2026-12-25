/**
 * Sanad Phase B — one collection run (Telegram, then JSearch). Shared by the daily cron and the admin's
 * manual «شغّل التجميع دلوقتي» button so both take the same gates, caps and search cache.
 *
 * The search cache is per Cairo day: a second run on the same day re-uses every complete search and costs
 * no JSearch request. Public job data only; it sends nothing to anyone.
 *
 * One run cannot do it all in its four minutes, so the crons split it into waves: `core` (the first fields' searches), `workers` (#146),
 * `areas` (#159: any job, town by town) and `telegram` (#159: every channel and the labour ministry's list, every day of the week). The manual button reads Telegram and `core`.
 * `indeed` (#162) and `bulletin` (#163, the labour ministry's: is there a new issue?) run every day too.
 */

/** The whole run must finish well inside cron.sh's 600 s curl limit (review P14). */
export const RUN_BUDGET_MS = 240_000;
/** One lane read 15 of the core run's 30 searches before the deadline, every day (found Dec 24, 2026). */
const JSEARCH_LANES = 3;
/** One post takes over a second to store; with three lanes the first full run (Dec 24, 2026) reached 28 of the 35 channels. */
const TELEGRAM_LANES = 6;
/** A run after a day off, or a wave's first, looks three days back; the posts between would never be read. A second run of the same day keeps
 * the first one's window: the search cache is per window. */
export function searchWindow(last: { atMs?: unknown; window?: unknown } | undefined, nowMs: number): SanadSearchWindow {
  if (typeof last?.atMs !== 'number') return '3days';
  if (last.window === '3days' && businessYmd(last.atMs) === businessYmd(nowMs)) return '3days';
  return nowMs - last.atMs < 36 * 3_600_000 ? 'today' : '3days';
}
const REPORT = { core: 'sanad_config/collection_last_run', workers: 'sanad_config/collection_last_run_workers',
  areas: 'sanad_config/collection_last_run_areas', telegram: 'sanad_config/collection_last_run_telegram', indeed: 'sanad_config/collection_last_run_indeed',
  bulletin: 'sanad_config/collection_last_run_bulletin' } as const;
/** No paid search in them, and the people who ask on a Friday want Friday's jobs. */
const FREE_WAVES: ReadonlySet<SanadRunWave> = new Set(['telegram', 'indeed', 'bulletin']);
export type SanadRunWave = keyof typeof REPORT;
export const isRunWave = (value: unknown): value is SanadRunWave => typeof value === 'string' && Object.hasOwn(REPORT, value);
/** A town is read every second run day, and Friday and Saturday are off: after them the last read is four days back. */
export const areaWindow = (weekday: string): SanadSearchWindow => weekday === 'sunday' || weekday === 'monday' ? 'week' : '3days';

/** The latest run that read the channels: the wave of its own, or the manual button. */
export async function lastTelegramRun(db: import('firebase-admin/firestore').Firestore): Promise<{ atMs: number; perChannel: unknown[]; error: string | null } | null> {
  const runs = (await Promise.all([db.doc(REPORT.telegram).get(), db.doc(REPORT.core).get()])).map(snap => snap.data())
    .filter(run => run && typeof run.atMs === 'number' && (run.telegram?.perChannel || run.telegram?.error));
  const last = runs.sort((a, b) => b!.atMs - a!.atMs)[0];
  return last ? { atMs: last.atMs, perChannel: last.telegram.perChannel ?? [], error: last.telegram.error ?? null } : null;
}
import { recordSourceRun } from '../ops/source-alerts';
import { jsearchCaps, jsearchKeys } from '../sources/keyring';
import { businessYmd } from '../../tz';
import type { SanadSearchWindow } from './roles';

export type SanadRunResult =
  | { ok: true; skipped: 'disabled' | 'not_a_working_day' | 'busy' }
  | { ok: true; ms: number; telegram: unknown; jsearch: unknown; egywork?: unknown; indeed?: unknown; bulletin?: unknown }
  | { ok: false; partial: true; error: 'seed_collection_failed'; ms: number; telegram: unknown; jsearch: { error: 'collection_failed' } };

/** Latest completed/partial collection summary, public job counters only; no new collection. */
export async function saveCollectionRunReport(db: import('firebase-admin/firestore').Firestore, result: SanadRunResult, nowMs: number, run: { wave?: SanadRunWave; window?: SanadSearchWindow } = {}): Promise<void> {
  if ('skipped' in result) return;
  await db.doc(REPORT[run.wave ?? 'core']).set({ ...result, ...(run.window ? { window: run.window } : {}), atMs: nowMs, dataClass: 'public' });
}

let running = false;

/**
 * `manual` skips only the working-day gate (the owner's test button). The enable flags, the monthly cap, the
 * provider's own quota and the per-day search cache all still apply.
 */
export async function runSanadCollection(opts: { manual?: boolean; wave?: SanadRunWave; publishPicture?: import('./collect-free').PublishPicture } = {}): Promise<SanadRunResult> {
  const wave = opts.wave ?? 'core';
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
  const { businessWeekday } = await import('@/lib/tz');
  const weekday = businessWeekday(now);
  if (!opts.manual && !FREE_WAVES.has(wave)) {
    if (weekday === 'friday' || weekday === 'saturday' || holidays.has(businessYmd(now))) {
      return { ok: true, skipped: 'not_a_working_day' };
    }
  }

  // One run per process at a time (a double click, or the button during the cron). The search lease
  // already prevents paying twice; this just avoids two runs racing over the same pairs.
  if (running) return { ok: true, skipped: 'busy' };
  running = true;
  try {
    const { collectEgywork, collectSeed, collectTelegram } = await import('@/lib/sanad/jobs/collect');
    const deadlineMs = startedAt + RUN_BUDGET_MS;
    if (wave === 'indeed' || wave === 'bulletin') {
      const { collectBulletin, collectIndeed } = await import('@/lib/sanad/jobs/collect-free');
      const run = { db, nowMs: now, deadlineMs, holidays };
      const read = await (wave === 'indeed' ? collectIndeed(run) : collectBulletin({ ...run, publish: opts.publishPicture })).catch(() => ({ error: 'collection_failed' }));
      const other = { skipped: 'other_wave' }, result: SanadRunResult = { ok: true, ms: Date.now() - startedAt, telegram: other, jsearch: other, [wave]: read };
      // Most days nothing is new: the report of the last issue read stays.
      if (!('nothingNew' in read)) await saveCollectionRunReport(db, result, now, { wave });
      return result;
    }
    const apiKeys = jsearchKeys(process.env);
    const caps = jsearchCaps(process.env, apiKeys);
    const { areaSeed, WORKER_SEED } = await import('@/lib/sanad/jobs/roles');
    const window = wave === 'areas' ? areaWindow(weekday) : searchWindow((await db.doc(REPORT[wave]).get()).data(), now);
    const search = { lanes: JSEARCH_LANES, window, ...(wave === 'workers' ? { seed: WORKER_SEED, source: 'jsearch_workers' }
      : wave === 'areas' ? { seed: areaSeed(Math.floor(Date.parse(`${businessYmd(now)}T00:00:00Z`) / 86_400_000)), source: 'jsearch_areas' } : {}) };

    // One short request, so it goes before the channels: they can use up all the time there is.
    const egywork = wave === 'telegram' ? await collectEgywork({ db, nowMs: now, deadlineMs, holidays }).catch(() => ({ error: 'collection_failed' })) : undefined;
    // Telegram first: free, and independent of the paid provider.
    const telegram = wave !== 'telegram' && !(opts.manual && wave === 'core') ? { skipped: 'other_wave' } : await collectTelegram({ db, nowMs: now, deadlineMs, holidays, lanes: TELEGRAM_LANES }).catch(async () => {
      await recordSourceRun({ db }, { source: 'telegram', nowMs: now, ok: false, yielded: 0 });
      return { error: 'collection_failed' };
    });
    let jsearch;
    try {
      jsearch = wave === 'telegram' ? { skipped: 'other_wave' } : apiKeys.length ? await collectSeed({ db, nowMs: now, apiKeys, caps, deadlineMs, holidays, ...search }) : { skipped: 'no_key' };
    } catch {
      const result: SanadRunResult = { ok: false, partial: true, error: 'seed_collection_failed', ms: Date.now() - startedAt, telegram, jsearch: { error: 'collection_failed' } };
      await saveCollectionRunReport(db, result, now, { wave, window });
      return result;
    }
    const result: SanadRunResult = { ok: true, ms: Date.now() - startedAt, telegram, jsearch, ...(egywork ? { egywork } : {}) };
    await saveCollectionRunReport(db, result, now, { wave, window });
    return result;
  } finally {
    running = false;
  }
}
