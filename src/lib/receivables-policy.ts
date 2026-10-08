import { businessYmd } from './tz';
export const DEFAULT_WRITE_OFF_MS = Date.parse('2026-10-08T00:00:00+03:00');
export type ReceivablesTab = 'current' | 'overdue' | 'written-off';
export function receivablesTab(dateMs: number, cutoffMs: number, monthlyClose: boolean, nowMs = Date.now()): ReceivablesTab | null {
  if (!Number.isFinite(dateMs)) return null;
  if (dateMs < cutoffMs) return 'written-off';
  if (!monthlyClose) return 'current';
  const month = businessYmd(nowMs).slice(0, 7);
  const taskMonth = businessYmd(dateMs).slice(0, 7);
  return taskMonth === month ? 'current' : taskMonth < month ? 'overdue' : null;
}
