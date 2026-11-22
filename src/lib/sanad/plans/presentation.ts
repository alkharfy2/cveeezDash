import type { SanadPlansConfig, Subscription } from './types';

export function activePlans(config: SanadPlansConfig, test: boolean) {
  return config.plans.filter(p => p.active).map(({ id, track, labelAr, priceEgp, durationDays, returning }) =>
    ({ id, track, labelAr, priceEgp, durationDays, returning, sellable: test || priceEgp !== null }));
}
export function subscriptionSummary(sub: Subscription | undefined) {
  return sub ? { status: sub.status, track: sub.track, planId: sub.planId, endsAtMs: sub.endsAtMs, test: sub.test } : null;
}
