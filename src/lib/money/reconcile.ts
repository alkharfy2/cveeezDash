export interface Mismatch {
  targetType: 'task' | 'order';
  targetId: string;
  expected: number;
  ledger: number;
  diff: number;
  likelyCause?: string;
}
export interface ReconcileReport { date: string; mismatches: Mismatch[]; touched: number }
export function compareTarget(targetType: 'task' | 'order', targetId: string, expected: number, ledger: number): Mismatch | null {
  const diff = Math.round((expected - ledger) * 100) / 100;
  return Math.abs(diff) < 0.01 ? null : { targetType, targetId, expected, ledger, diff, likelyCause: targetType === 'task' && ledger === 0 && expected > 0 ? 'client_write_not_hooked' : 'allocation_total_mismatch' };
}
export function cleanDays(reports: ReconcileReport[]): number {
  let count = 0;
  for (let i = 0; i < reports.length; i++) {
    if (reports[i].mismatches.length) break;
    if (i && new Date(reports[i - 1].date + 'T00:00:00Z').getTime() - new Date(reports[i].date + 'T00:00:00Z').getTime() !== 86400000) break;
    count++;
  }
  return count;
}
