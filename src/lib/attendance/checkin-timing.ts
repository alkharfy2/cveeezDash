import type { AttendanceSettings, LocationVerdict } from './settings-types';

/**
 * حكم طلب الانصراف (قرار المالك، أكتوبر 2026):
 *  - الزرار متاح لحد `checkoutUntilMs` بس (الصباحي لحد 7). بعده اليوم بيتقفل تلقائي.
 *  - اللي حاضر «من المكتب» لازم يكون فعلاً في المكتب وهو بيسجّل الانصراف.
 *    مكتب مش متسجّل في الإعدادات = إعداد ناقص مش مخالفة، فمبنرفضش.
 */
export function checkoutDecision(p: {
  status: string;
  nowMs: number;
  endMs: number;
  checkoutUntilMs: number;
  officeVerdict: LocationVerdict | null;
}): { ok: true; earlyLeaveMinutes: number } | { ok: false; error: 'checkout-closed' | 'not-at-office' } {
  if (p.checkoutUntilMs > 0 && p.nowMs > p.checkoutUntilMs) return { ok: false, error: 'checkout-closed' };
  if (p.status === 'present_offline' && p.officeVerdict
      && !p.officeVerdict.verified && p.officeVerdict.reason !== 'no-locations-configured') {
    return { ok: false, error: 'not-at-office' };
  }
  const earlyLeaveMinutes = p.endMs > 0 && p.nowMs < p.endMs ? Math.max(1, Math.round((p.endMs - p.nowMs) / 60_000)) : 0;
  return { ok: true, earlyLeaveMinutes };
}

export function classifyTiming(deadlineMs: number, nowMs: number, lateExtendedUntilMs: number, settings: AttendanceSettings): 'ontime' | 'late' | 'closed' {
  const graceEnd = Math.max(deadlineMs + settings.graceMinutes * 60_000, lateExtendedUntilMs || 0);
  if (nowMs <= graceEnd) return 'ontime';
  return nowMs <= deadlineMs + settings.lateCutoffMinutes * 60_000 ? 'late' : 'closed';
}
export function checkInTiming(existing: Record<string, unknown> | null, deadlineMs: number, nowMs: number, settings: AttendanceSettings) {
  const at = existing?.checkInAt as { toMillis?: () => number } | string | number | undefined;
  const first = typeof at === 'number' ? at : typeof at === 'string' ? Date.parse(at) : at?.toMillis?.();
  const retry = ['present_online', 'present_offline'].includes(String(existing?.status)) && first != null && Number.isFinite(first);
  const atMs = retry ? first! : nowMs;
  const timing = classifyTiming(deadlineMs, atMs, Number(existing?.lateExtendedUntilMs) || 0, settings);
  return { rejected: !retry && timing === 'closed', late: timing !== 'ontime', lateMinutes: timing === 'ontime' ? 0 : Math.max(1, Math.round((atMs - deadlineMs) / 60_000)) };
}
