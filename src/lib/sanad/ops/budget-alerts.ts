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

const CREDIT_EVERY_MS = 6 * 3_600_000;
/** The provider answered 402: no prepaid balance left (2026-12-23, mid-campaign, with nobody told). Repeated every 6 hours until it is paid. */
export async function alertNoCredit(deps: OpsAlertDeps, input: { provider: string; nowMs: number }): Promise<void> {
  try {
    const runtime = deps.runtime ?? await readSanadRuntimeFresh(deps.env, deps.db);
    if (!runtime.enabled || runtime.killed || runtime.dryRun) return;
    const name = input.provider.startsWith('gemini') ? 'Gemini' : input.provider;
    await alertOps(deps, { key: `no_credit_${input.provider}_${Math.floor(input.nowMs / CREDIT_EVERY_MS)}`,
      titleAr: '🔴 سند: رصيد الذكاء الاصطناعي خلص',
      bodyAr: `مزوّد ${name} بيرفض الطلبات لأن الرصيد المدفوع خلص. سند مش هيقدر يقرا ملفات الـCV ولا يرد على أسئلة العملاء لحد ما الرصيد يتشحن.`,
      link: '/dashboard/sanad/supply' });
  } catch { sanadLog.error('ops:budget', 'alert_failed'); }
}
