import { businessYmd } from '@/lib/tz';
import { shiftYmd } from '../daily/summary-store';
import { readSanadRuntimeFresh } from '../config';
import { sanadLog } from '../redact';
import { alertOps, opsAlertId, type OpsAlertDeps } from './alert';

/** One bounded rolling document per approved public source; no error text or customer data.
 * Only callers that actually ran an enabled source invoke this (cached/skipped runs are excluded). */
export async function recordSourceRun(deps: OpsAlertDeps, input: {
  source: string; nowMs: number; ok: boolean; yielded: number;
  /** Sporadic sources (single Telegram channels) alert on failure only, never on a quiet day. */
  zeroYieldAlert?: boolean;
}): Promise<void> {
  try {
    const runtime = deps.runtime ?? await readSanadRuntimeFresh(deps.env, deps.db);
    if (!runtime.enabled || runtime.killed || runtime.dryRun) return;
    const ymd = businessYmd(input.nowMs), from = shiftYmd(ymd, -7);
    const ref = deps.db.doc(`sanad_source_health/${opsAlertId(input.source)}`);
    const reason = await deps.db.runTransaction(async tx => {
      const old = (await tx.get(ref)).data()?.days as Record<string, number> | undefined;
      const latest = [...Object.keys(old ?? {}), ymd].sort().at(-1)!;
      const days = Object.fromEntries(Object.entries(old ?? {}).filter(([day]) => day >= shiftYmd(latest, -7) && day <= latest));
      const previousYield = Object.entries(days).some(([day, n]) => day >= from && day < ymd && n > 0);
      if (ymd >= shiftYmd(latest, -7)) days[ymd] = Math.max(days[ymd] ?? 0, Math.max(0, input.yielded));
      tx.set(ref, { days, atMs: input.nowMs });
      return !input.ok ? 'failed' : days[ymd] === 0 && previousYield && input.zeroYieldAlert !== false ? 'zero_yield' : null;
    });
    if (reason) await alertOps(deps, { key: `source_${input.source}_${ymd}`,
      titleAr: '⚠️ سند: مصدر وظائف متوقف',
      bodyAr: `المصدر: ${input.source}. ${reason === 'failed' ? 'فشل تشغيل المصدر.' : 'لم ينتج وظائف اليوم رغم وجود نتائج خلال آخر ٧ أيام.'}`,
      link: '/dashboard/sanad/supply' });
  } catch { sanadLog.error('ops:source', 'observation_failed'); }
}
