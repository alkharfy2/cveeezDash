/**
 * Entitlements — DASHBOARD SHIM. Everything is granted, always.
 *
 * On cveeez.net this module decides what a paying tier unlocks: watermark-free
 * PDFs, the AI tools, the premium templates, a download cap. All of that is
 * correct for a self-serve product where the visitor has not paid yet.
 *
 * In the dashboard the client already paid a human being before the task was
 * ever created, and the person at the keyboard is an employee producing that
 * client's deliverable. A paywall here would be the company charging itself —
 * it would block a moderator from finishing an order that is already sold.
 *
 * The site's 19 call sites are left completely untouched. That is the point of
 * a shim: the editor keeps asking "am I allowed to?", the answer is just always
 * yes, and no edit is needed in 45 UI files that would otherwise have to be
 * re-audited every time the upstream editor changes.
 *
 * The gate that DOES apply to the dashboard is the payment/delivery gate on
 * /api/tasks/deliver, which is server-enforced and unaffected by this file.
 */

/** Kept structurally identical to upstream so imports and types line up. */
export type FeatureKey = string;

/** No-op: upstream loads the signed-in user's tier. There are no tiers here. */
export function useHydrateEntitlement(): void {
  /* nothing to hydrate — see the file header */
}

export function useEntitlement(_key: FeatureKey): {
  allowed: boolean;
  granted: boolean;
  quotaOk: boolean;
  tier: string;
  openPaywall: () => void;
} {
  return {
    allowed: true,
    // `granted` is upstream's STRICT flag, used for gates that must fail closed
    // (removing the PDF watermark). Here it is deliberately true as well: a
    // moderator's export must never carry a "made with cveeez.net — upgrade"
    // footer on a CV the client paid for.
    granted: true,
    quotaOk: true,
    tier: 'staff',
    // Reached only if a paywall UI survives the port. It must do nothing rather
    // than throw — a dead button is a cosmetic bug, an exception is a blank page.
    openPaywall: () => {},
  };
}

/**
 * Upstream exposes a zustand store here. Kept as a minimal stand-in so any
 * `useEntitlementStore(selector)` call that slipped through still resolves.
 */
/**
 * The shape upstream's store exposes, with everything unlimited.
 *
 * `current` is a real object rather than null: several ported panels read
 * `current.tier` and `current.aiQuota` to draw a "3 of 5 uses left" chip, and a
 * null there is a crash, not a hidden chip. Quotas are set absurdly high rather
 * than infinite so any arithmetic on them still produces a number.
 */
const STAFF_ENTITLEMENT = {
  tier: 'staff',
  features: new Proxy({} as Record<string, boolean>, { get: () => true }),
  aiQuota: { used: 0, limit: 9_999, remaining: 9_999 },
  paywallOpenFor: null as string | null,
};

export function useEntitlementStore<T>(
  selector: (s: {
    current: typeof STAFF_ENTITLEMENT;
    openPaywall: () => void;
    closePaywall: () => void;
    paywallOpenFor: string | null;
  }) => T,
): T {
  return selector({
    current: STAFF_ENTITLEMENT,
    openPaywall: () => {},
    closePaywall: () => {},
    paywallOpenFor: null,
  });
}
