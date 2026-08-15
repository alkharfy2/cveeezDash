/**
 * Server-side entitlements — DASHBOARD SHIM. Unlimited, always.
 *
 * The site's version (535 lines) is the paid product's meter: tiers, AI quotas,
 * a lifetime download cap, per-CV unlocks. It reads and WRITES
 * `users/{uid}/cv-v2-entitlements` and `users/{uid}/cv-v2-unlocks` — collections
 * that do not exist in this project's Firestore, which is how the ported PDF
 * export came back 500 in production instead of a file.
 *
 * More importantly it is the wrong idea here, in exactly the way the
 * client-side `use-entitlement` shim is: the person exporting is an EMPLOYEE
 * producing a CV a client already paid a human for. Metering that download
 * means the company throttling its own staff mid-order, and a "you have used
 * your 3 downloads" error on an order that has been paid is indefensible.
 *
 * So every gate answers yes and every meter is a no-op. The signatures are kept
 * exactly, so the ported routes need no edit — the same contract as the other
 * shims in this port.
 *
 * ⚠️ NOT a general-purpose stub. The gate that DOES govern this product is the
 * server-enforced payment check on /api/tasks/deliver, which decides whether a
 * finished CV may be SENT to the client. That one is real, unaffected by this
 * file, and must never be shimmed away.
 */

/** Mirrors the site's Entitlement shape closely enough for its consumers. */
export interface Entitlement {
  id: string;
  userId: string;
  updatedAt: string;
  tier: 'free' | 'pro' | 'business' | 'bundle';
  features: Record<string, boolean>;
  aiQuota: { used: number; limit: number };
  downloadsQuota: { used: number; limit: number };
}

/**
 * The exact shape the site's meters return, so its routes read it unchanged.
 * Getting this wrong is not cosmetic — the ported routes branch on `allowed`
 * and print `used`/`limit`, and a missing key is a runtime crash inside a
 * download handler.
 */
interface Meter {
  allowed: boolean;
  used: number;
  limit: number;
  tier: Entitlement['tier'];
}

/** `limit: -1` is the site's own sentinel for "unmetered". */
const UNLIMITED = -1;

function staffEntitlement(uid: string): Entitlement {
  return {
    id: `staff-${uid}`,
    userId: uid,
    updatedAt: new Date().toISOString(),
    tier: 'business',
    // Proxy rather than an enumerated list: the site gates ~25 named features
    // and adds more over time. Answering yes to any key means a new upstream
    // feature never silently arrives locked.
    features: new Proxy({} as Record<string, boolean>, { get: () => true }),
    aiQuota: { used: 0, limit: UNLIMITED },
    downloadsQuota: { used: 0, limit: UNLIMITED },
  };
}

export async function loadEntitlementServer(uid: string): Promise<Entitlement> {
  return staffEntitlement(uid);
}

export function isBundleSubscriber(_ent: Entitlement | null): boolean {
  return true;
}

export interface CvUnlockVerdict {
  unlocked: boolean;
  reason?: string;
}

/** Every CV is unlocked — see the header. */
export async function verifyCvUnlock(
  _uid: string,
  _cvDocId?: string | null,
  _opts?: unknown,
): Promise<CvUnlockVerdict> {
  return { unlocked: true };
}

export async function hasCvUnlock(_uid: string, _cvDocId?: string | null): Promise<boolean> {
  return true;
}

export async function unlockSingleCv(_uid: string, _cvDocId: string): Promise<void> {
  /* nothing to unlock */
}

export async function upgradeUserToTier(..._args: unknown[]): Promise<void> {
  /* no tiers here */
}

/**
 * Meters. All return "allowed, unlimited" and record nothing.
 *
 * `remaining: -1` matches the site's unmetered sentinel, which its callers
 * already special-case to skip the write and the "you have N left" copy.
 */
export async function consumeDownload(_uid: string): Promise<Meter> {
  return { allowed: true, used: 0, limit: UNLIMITED, tier: 'business' };
}

export async function refundDownload(_uid: string): Promise<void> {
  /* nothing was consumed */
}

export async function consumeAiQuota(_uid: string): Promise<Meter> {
  return { allowed: true, used: 0, limit: UNLIMITED, tier: 'business' };
}

export async function consumeAiQuotaBulk(
  _uid: string,
  n: number,
): Promise<Meter & { needed: number }> {
  return { allowed: true, used: 0, limit: UNLIMITED, tier: 'business', needed: Math.max(1, Math.floor(n)) };
}

export async function refundAiQuota(_uid: string): Promise<void> {
  /* nothing was consumed */
}

export async function refundAiQuotaBulk(_uid: string, _n: number): Promise<void> {
  /* nothing was consumed */
}
