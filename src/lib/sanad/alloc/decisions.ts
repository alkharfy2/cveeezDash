import type { Allocation, AllocHistory, BackstopEntry, EmployerLedger, ReleaseReason } from './types';
export const DAY_MS = 86_400_000;
/** The list never left because a colleague had the chat (#180): the customer has not seen these jobs, so they can still get them. */
const UNSEEN_LIST = ['handoff', 'gateway_control', 'owner_changed', 'funnel_paused'];
/** A release reserveAllocation will never re-offer to the same customer (DECISIONS #86: one kit re-offer). */
export function finallyReleased(a: Pick<Allocation, 'state' | 'releaseReason' | 'channel' | 'kitReoffers' | 'digestExclusionReason'>): boolean {
  if (a.releaseReason === 'digest_excluded' && UNSEEN_LIST.includes(a.digestExclusionReason ?? '')) return false;
  return a.state === 'released' && (!isReofferable(a.releaseReason)
    || a.channel === 'kit' && a.releaseReason === 'kit_undelivered' && (a.kitReoffers ?? 0) >= 1);
}
export function isReofferable(reason: ReleaseReason | null): boolean {
  // over_cap / merged_over_cap may be caused by sends still in flight; reserve re-checks every cap anyway.
  return reason === 'ack_timeout' || reason === 'kit_undelivered' || reason === 'subscription_inactive'
    || reason === 'over_cap' || reason === 'merged_over_cap';
}
export function pruneBackstop(entries: readonly BackstopEntry[], nowMs: number): BackstopEntry[] {
  return entries.filter(e => e.state === 'reserved' || e.state === 'authorised' || e.atMs > nowMs - 30 * DAY_MS)
    .sort((a, b) => (a.reservedAtMs ?? a.atMs) - (b.reservedAtMs ?? b.atMs) || a.allocId.localeCompare(b.allocId));
}
/** Zero-based position; missing entries are ineligible too. */
export function backstopPosition(entries: readonly BackstopEntry[], allocId: string, nowMs: number): number {
  return pruneBackstop(entries, nowMs).findIndex(e => e.allocId === allocId);
}
export function pruneEmployer(ledger: EmployerLedger, nowMs: number): EmployerLedger {
  return { ...ledger, roles: Object.fromEntries(Object.entries(ledger.roles).map(([role, entries]) => [role, pruneBackstop(entries, nowMs)])) };
}
export function inReapplyWindow(lastAtMs: number | null | undefined, nowMs: number, days: number): boolean {
  return lastAtMs != null && lastAtMs > nowMs - days * DAY_MS;
}
export const recentInboxSends = (sends: readonly number[], nowMs: number) => sends.filter(at => at > nowMs - 7 * DAY_MS);
export const isApplied = (entry: { state: string }) => ['authorised', 'consumed', 'delivered'].includes(entry.state);
export const recentInboxCustomers = (customers: Record<string, number>, nowMs: number, days: number) =>
  Object.fromEntries(Object.entries(customers).filter(([, at]) => inReapplyWindow(at, nowMs, days)));
export function historyFor(a: Pick<Allocation, 'history'>, entry: AllocHistory): AllocHistory[] {
  return [...a.history, entry].slice(-20);
}
export function sweepReason(a: Allocation, nowMs: number): ReleaseReason | 'review' | null {
  if (a.state === 'authorised' && !a.needsReview && a.authLeaseUntilMs !== null && a.authLeaseUntilMs <= nowMs) return 'review';
  if (a.state !== 'reserved') return null;
  if (a.ackDeadlineMs <= nowMs && a.digestDeliveredAtMs === null) return 'ack_timeout';
  if (a.channel === 'email' && a.approvalDeadlineMs !== null && a.approvalDeadlineMs <= nowMs && a.approvedAtMs === null) return 'unapproved';
  if (a.channel === 'kit' && a.deliverDeadlineMs !== null && a.deliverDeadlineMs <= nowMs) return 'kit_undelivered';
  return null;
}
