import type { AttendanceSettings } from './settings-types';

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
