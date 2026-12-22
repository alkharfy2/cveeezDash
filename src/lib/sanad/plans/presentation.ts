import { awaitingFirstList } from './subscription';
import type { SanadPlansConfig, Subscription } from './types';

/** `paidBefore`: whether the customer has an earlier paid period — the returning price needs one, the trial needs none.
 * Leave it out to list every active plan. */
export function activePlans(config: SanadPlansConfig, test: boolean, paidBefore?: boolean) {
  return config.plans.filter(p => p.active && (paidBefore === undefined || (paidBefore ? !p.trial : !p.returning))).map(({ id, track, labelAr, priceEgp, durationDays, returning }) =>
    ({ id, track, labelAr, priceEgp, durationDays, returning, sellable: test || priceEgp !== null }));
}
export function subscriptionSummary(sub: Subscription | undefined) {
  return sub ? { status: sub.status, track: sub.track, planId: sub.planId, endsAtMs: sub.endsAtMs, test: sub.test,
    ...(awaitingFirstList(sub) ? { awaitingFirstList: true } : {}) } : null;
}
