import { readSanadRuntimeFresh } from '../config';
import { sanadLog } from '../redact';
import { alertOps, type OpsAlertDeps } from './alert';

export async function alertBudget(deps: OpsAlertDeps, input: {
  api: string; period: string; reason?: string; threshold?: 70 | 90; cap?: string;
}): Promise<void> {
  try {
    const runtime = deps.runtime ?? await readSanadRuntimeFresh(deps.env, deps.db);
    if (!runtime.enabled || runtime.killed || runtime.dryRun) return;
    const reason = input.reason ?? `${input.cap ?? 'total'}_${input.threshold}`;
    await alertOps(deps, { key: `budget_${input.api}_${input.period}_${reason}`,
      titleAr: input.reason ? '⚠️ سند: الميزانية منعت طلبًا' : '⚠️ سند: اقتراب حد الميزانية',
      bodyAr: `API: ${input.api}. الفترة: ${input.period}. ${input.reason ? `سبب المنع: ${input.reason}.${input.cap ? ` الحد: ${input.cap}.` : ''}` : `الحد: ${input.cap ?? 'total'}، تم بلوغ ${input.threshold}٪ من المصروف والمحجوز.`}`,
      link: '/dashboard/sanad/supply' });
  } catch { sanadLog.error('ops:budget', 'alert_failed'); }
}
