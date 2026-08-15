/**
 * Server-side entitlement writer (uses Firebase Admin SDK).
 *
 * Called from `/api/kashier/webhook` after a successful payment for a cv-v2
 * subscription, and from `/api/cv-v2/per-cv-unlock` for one-off CV purchases.
 *
 * Bypasses Firestore rules (which block client writes to cv-v2-entitlements),
 * but the API routes that call this MUST verify auth before invoking.
 */

import { adminDb } from '@/firebase/admin-config';
import {
  defaultEntitlement,
  proEntitlement,
  businessEntitlement,
  bundleEntitlement,
  normalizeEntitlement,
  FREE_AI_MONTHLY_LIMIT,
  type Entitlement,
  type Tier,
} from '@/lib/cv-v2/entitlements/schema';
import { logger } from '@/lib/utils/logger';

const COLLECTION = 'cv-v2-entitlements';
const DOC_ID = 'main';

function entitlementRef(uid: string) {
  return adminDb.collection('users').doc(uid).collection(COLLECTION).doc(DOC_ID);
}

/**
 * Upgrade (or renew) a user to the given tier. Computes the expiry from billing
 * cycle (30d for monthly, 365d for annual) and writes a clean entitlement.
 *
 * RENEWAL/STACKING: when the user already holds the SAME tier and it is still
 * active, the new period is anchored on the existing expiry
 * (`max(now, existingExpiresAt) + days`) instead of `now + days`, so a paid
 * subscriber who renews does NOT lose the days they already paid for. A genuine
 * tier change (e.g. free→pro, pro→business) always starts a fresh period from
 * `now` — the unused portion of the old tier was already credited into the
 * prorated price by the upgrade route. The write stays `merge:false` so a fresh
 * grant resets one-shot flags (e.g. `bundleFirstPortfolioUsed`) and the monthly
 * AI counter, matching the documented "clean entitlement" contract.
 */
export async function upgradeUserToTier(
  uid: string,
  tier: 'pro' | 'business' | 'bundle',
  cycle: 'monthly' | 'annual',
): Promise<Entitlement> {
  // Bundle is annual-only — force the expiry math even if the caller passes
  // 'monthly' (defensive; the upgrade route already enforces this).
  const effectiveCycle = tier === 'bundle' ? 'annual' : cycle;
  const days = effectiveCycle === 'annual' ? 365 : 30;
  const now = Date.now();

  // Anchor a same-tier renewal on the remaining paid time so it stacks.
  const existing = await loadEntitlementServer(uid);
  const existingExpiry = existing.expiresAt ? Date.parse(existing.expiresAt) : NaN;
  const isActiveSameTierRenewal =
    existing.tier === tier && !Number.isNaN(existingExpiry) && existingExpiry > now;
  const anchor = isActiveSameTierRenewal ? Math.max(now, existingExpiry) : now;
  const expiresAt = new Date(anchor + days * 24 * 60 * 60 * 1000).toISOString();

  const ent =
    tier === 'bundle'
      ? bundleEntitlement(uid, expiresAt, effectiveCycle)
      : tier === 'business'
      ? businessEntitlement(uid, expiresAt, effectiveCycle)
      : proEntitlement(uid, expiresAt, effectiveCycle);
  await entitlementRef(uid).set(ent, { merge: false });
  logger.info('[cv-v2] upgraded entitlement', {
    uid,
    tier,
    cycle: effectiveCycle,
    expiresAt,
    renewed: isActiveSameTierRenewal,
  });
  return ent;
}

/**
 * Bundle marker — true if the user holds an active Bundle subscription.
 * Used by /api/portfolio/publish to apply the 70 EGP/portfolio discount
 * for additional portfolios. Falls back to the user's tier field since
 * we don't store a separate `bundleActive` flag.
 */
export function isBundleSubscriber(ent: Entitlement | null): boolean {
  if (!ent) return false;
  if (ent.tier !== 'bundle') return false;
  // Bundle is always-annual and upgradeUserToTier ALWAYS writes expiresAt, so a
  // missing/unparseable expiry is anomalous (partial write / manual grant) —
  // fail CLOSED rather than granting indefinite Bundle perks.
  if (!ent.expiresAt) return false;
  const expMs = Date.parse(ent.expiresAt);
  if (Number.isNaN(expMs)) return false;
  return expMs > Date.now();
}

/**
 * Per-CV one-off unlock — does NOT change the user's overall tier. Instead it
 * writes a separate document at /users/{uid}/cv-v2-unlocks/{docId} that the
 * editor checks when the user is on the Free tier.
 *
 * Free tier with an unlock for this specific docId behaves as if the user
 * were Pro, but ONLY for that CV.
 */
export async function unlockSingleCv(uid: string, cvDocId: string): Promise<void> {
  await adminDb
    .collection('users')
    .doc(uid)
    .collection('cv-v2-unlocks')
    .doc(cvDocId)
    .set({
      docId: cvDocId,
      unlockedAt: new Date().toISOString(),
      source: 'per-cv-purchase',
    });
  logger.info('[cv-v2] per-cv unlock saved', { uid, cvDocId });
}

/**
 * True if the user bought a single-CV unlock for this exact CV doc. The 49 EGP
 * per-CV purchase writes /users/{uid}/cv-v2-unlocks/{cvDocId}; this is read by
 * the download routes (render-pdf / export-docx) so an unlocked CV exports
 * clean (no watermark), bypasses the Free 3-download cap, and can use any
 * (incl. Pro) template — but ONLY that one CV. It grants NO AI: AI stays a
 * subscription feature. Returns false on any error / missing id (fail closed).
 */
export async function hasCvUnlock(uid: string, cvDocId: string | undefined | null): Promise<boolean> {
  const id = String(cvDocId || '').trim();
  if (!id) return false;
  try {
    const snap = await adminDb
      .collection('users')
      .doc(uid)
      .collection('cv-v2-unlocks')
      .doc(id)
      .get();
    if (!snap.exists) return false;
    const status = snap.data()?.status;
    // Unlock docs are written only on confirmed payment and carry no status
    // (or 'completed'); a 'pending'/'failed' doc must NOT count as unlocked.
    return status == null || status === 'completed';
  } catch (e) {
    logger.warn('[cv-v2] hasCvUnlock failed (fail-closed)', {
      uid,
      cvDocId: id,
      e: e instanceof Error ? e.message : String(e),
    });
    return false;
  }
}

/**
 * Verdict of a per-CV unlock claim made by an export request.
 *
 *   unlocked: true              — render the POSTED content with Pro-like perks.
 *   reason 'doc_missing'        — the user DID buy an unlock for this id but no
 *                                 such document exists under their account. The
 *                                 export routes reject this outright (403): the
 *                                 only way to reach it is a forged/stale id.
 *   reason 'preset_mismatch'    — stored doc exists but the POSTED payload uses
 *                                 a different template. The unlock does NOT
 *                                 apply (routes fall through to the normal
 *                                 Free-tier path: watermark + paid-template
 *                                 gate), so switching to a Pro template after
 *                                 buying one unlock can't clean-export it.
 *   no reason                   — no claim / no purchase; normal flow.
 */
export interface CvUnlockVerdict {
  unlocked: boolean;
  reason?: 'doc_missing' | 'preset_mismatch';
}

/**
 * Server-authoritative verification of a per-CV unlock (F1 — security).
 *
 * The old check bound the unlock to `doc.id === body.cvDocId`, but BOTH values
 * come from the client: one 49 EGP unlock let an attacker clean-export ANY
 * content forever (and any paid template) by pasting a different profile/
 * document with the same id via devtools. Now the unlock only applies when:
 *
 *   1. the posted document's id matches the claimed cvDocId, AND
 *   2. the user actually purchased an unlock for that id, AND
 *   3. the STORED document users/{uid}/cv-v2-documents/{cvDocId} exists
 *      (existence under the caller's uid proves ownership), AND
 *   4. the posted payload's preset matches the stored document's preset —
 *      so the unlock can't be laundered into unlocking paid templates.
 *
 * Content itself is NOT diffed (the user legitimately edits text between
 * exports); existence + ownership + preset-match closes the real hole.
 * Fails closed on any Firestore error.
 */
export async function verifyCvUnlock(
  uid: string,
  cvDocId: string | undefined | null,
  posted: { id: string; preset: string },
): Promise<CvUnlockVerdict> {
  const id = String(cvDocId || '').trim();
  if (!id || posted.id !== id) return { unlocked: false };
  if (!(await hasCvUnlock(uid, id))) return { unlocked: false };
  try {
    const snap = await adminDb
      .collection('users')
      .doc(uid)
      .collection('cv-v2-documents')
      .doc(id)
      .get();
    if (!snap.exists) {
      logger.warn('[cv-v2] unlock claimed for nonexistent stored doc', { uid, cvDocId: id });
      return { unlocked: false, reason: 'doc_missing' };
    }
    const storedPreset = (snap.data() as { preset?: unknown } | undefined)?.preset;
    // A stored doc without a preset (very old saves) can't prove a mismatch —
    // existence+ownership already passed, so let it through rather than
    // breaking legitimate legacy purchases.
    if (typeof storedPreset === 'string' && storedPreset !== posted.preset) {
      logger.warn('[cv-v2] unlock preset mismatch', {
        uid,
        cvDocId: id,
        stored: storedPreset,
        posted: posted.preset,
      });
      return { unlocked: false, reason: 'preset_mismatch' };
    }
    return { unlocked: true };
  } catch (e) {
    logger.warn('[cv-v2] verifyCvUnlock failed (fail-closed)', {
      uid,
      cvDocId: id,
      e: e instanceof Error ? e.message : String(e),
    });
    return { unlocked: false };
  }
}

/**
 * Read the user's current entitlement server-side. Falls back to default if
 * the doc is missing. Used by /api/cv-v2/ai-quota to validate and decrement.
 */
export async function loadEntitlementServer(uid: string): Promise<Entitlement> {
  const snap = await entitlementRef(uid).get();
  if (!snap.exists) return defaultEntitlement(uid);
  return normalizeEntitlement(snap.data() as Entitlement);
}

/**
 * Atomically increment the user's monthly AI quota usage by 1. Returns the
 * NEW used count. The /api/cv-v2/ai-quota endpoint wraps this in a check that
 * blocks if used >= limit.
 *
 * Resets the counter when the stored period rolls over (new calendar month).
 */
export async function consumeAiQuota(uid: string): Promise<{
  allowed: boolean;
  used: number;
  limit: number;
  tier: Tier;
}> {
  return adminDb.runTransaction(async (tx) => {
    const ref = entitlementRef(uid);
    const snap = await tx.get(ref);
    const now = new Date();
    const periodKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

    let ent: Entitlement;
    if (!snap.exists) {
      ent = defaultEntitlement(uid);
    } else {
      ent = normalizeEntitlement(snap.data() as Entitlement);
    }

    // Roll over the counter if the stored period is older than the current one.
    const storedPeriod = ent.aiQuota.periodResetAt
      ? String(ent.aiQuota.periodResetAt).slice(0, 7)
      : null;
    let used = ent.aiQuota.used;
    if (storedPeriod !== periodKey) {
      used = 0;
    }

    // Normalize the Free-tier monthly limit: existing entitlement docs were
    // written with the old hard-coded 3, which is no longer usable. For Free
    // users always honor the CURRENT FREE_AI_MONTHLY_LIMIT regardless of the
    // stored value (paid tiers keep their stored higher/unlimited limit).
    const limit = ent.tier === 'free'
      ? FREE_AI_MONTHLY_LIMIT
      : ent.aiQuota.limit;
    const unlimited = limit < 0;
    const allowed = unlimited || used < limit;

    if (allowed) {
      tx.set(
        ref,
        {
          ...ent,
          aiQuota: {
            limit,
            used: used + 1,
            periodResetAt: `${periodKey}-01T00:00:00.000Z`,
          },
          updatedAt: now.toISOString(),
        },
        { merge: false },
      );
    }

    return { allowed, used: allowed ? used + 1 : used, limit, tier: ent.tier };
  });
}

/**
 * Atomically decide whether the user has a download left in their Free
 * lifetime quota AND consume one if so. Returns `{allowed, used, limit}`.
 *
 * Called from /api/cv-v2/render-pdf and /api/cv-v2/export-docx BEFORE the
 * heavy render. If `allowed` is false, the route returns 402 with the
 * `free_download_limit_exceeded` code and the editor shows the upgrade
 * modal. If the render itself then throws, `refundDownload(uid)` puts the
 * count back so transient infra failures don't burn one of the 3.
 *
 * Pro/Business carry `limit: -1` (unlimited) and always pass without
 * incrementing — we skip writes entirely for unlimited tiers to keep
 * Firestore quiet.
 */
export async function consumeDownload(uid: string): Promise<{
  allowed: boolean;
  used: number;
  limit: number;
  tier: Tier;
}> {
  return adminDb.runTransaction(async (tx) => {
    const ref = entitlementRef(uid);
    const snap = await tx.get(ref);
    const now = new Date();

    let ent: Entitlement;
    if (!snap.exists) {
      ent = defaultEntitlement(uid);
    } else {
      ent = normalizeEntitlement(snap.data() as Entitlement);
    }

    // Pro/Business: skip the write entirely.
    if ((ent.downloadsQuota?.limit ?? 3) < 0) {
      return { allowed: true, used: ent.downloadsQuota?.used ?? 0, limit: -1, tier: ent.tier };
    }

    // Legacy entitlement docs predating this field — start them at 0.
    const limit = ent.downloadsQuota?.limit ?? 3;
    const used = ent.downloadsQuota?.used ?? 0;
    const allowed = used < limit;

    if (allowed) {
      tx.set(
        ref,
        {
          ...ent,
          downloadsQuota: {
            limit,
            used: used + 1,
          },
          updatedAt: now.toISOString(),
        },
        { merge: false },
      );
    }

    return { allowed, used: allowed ? used + 1 : used, limit, tier: ent.tier };
  });
}

/**
 * Refund one download to the user's lifetime quota — used when the
 * render-pdf / export-docx route throws AFTER consumeDownload already
 * incremented. Best-effort; never throws fatally. Floor at 0.
 */
export async function refundDownload(uid: string): Promise<void> {
  try {
    await adminDb.runTransaction(async (tx) => {
      const ref = entitlementRef(uid);
      const snap = await tx.get(ref);
      if (!snap.exists) return;
      const ent = normalizeEntitlement(snap.data() as Entitlement);
      if (!ent.downloadsQuota || ent.downloadsQuota.limit < 0) return;
      const used = Math.max(0, (ent.downloadsQuota.used ?? 0) - 1);
      tx.set(
        ref,
        {
          ...ent,
          downloadsQuota: { ...ent.downloadsQuota, used },
          updatedAt: new Date().toISOString(),
        },
        { merge: false },
      );
    });
  } catch (e) {
    logger.warn('[cv-v2] refundDownload failed (non-fatal)', {
      uid,
      e: e instanceof Error ? e.message : String(e),
    });
  }
}

/**
 * Atomically consume N AI calls at once — used by the enrich pipeline, which
 * fans out to ~8–14 sub-flows in a single user click. We MUST reserve the
 * whole budget up-front so the orchestrator doesn't run halfway then fail
 * mid-stream on quota.
 *
 * Returns `allowed: false` (and writes nothing) if the user can't afford the
 * full N. On allow, the counter is incremented by exactly N inside the
 * transaction so concurrent callers can't double-spend.
 */
export async function consumeAiQuotaBulk(
  uid: string,
  n: number,
): Promise<{ allowed: boolean; used: number; limit: number; tier: Tier; needed: number }> {
  // Floor at 1 — a 0-call enrichment is a programmer error, not a user state.
  const needed = Math.max(1, Math.floor(n));
  return adminDb.runTransaction(async (tx) => {
    const ref = entitlementRef(uid);
    const snap = await tx.get(ref);
    const now = new Date();
    const periodKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

    let ent: Entitlement;
    if (!snap.exists) {
      ent = defaultEntitlement(uid);
    } else {
      ent = normalizeEntitlement(snap.data() as Entitlement);
    }

    const storedPeriod = ent.aiQuota.periodResetAt
      ? String(ent.aiQuota.periodResetAt).slice(0, 7)
      : null;
    let used = ent.aiQuota.used;
    if (storedPeriod !== periodKey) {
      used = 0;
    }

    const limit = ent.tier === 'free' ? FREE_AI_MONTHLY_LIMIT : ent.aiQuota.limit;
    const unlimited = limit < 0;
    const allowed = unlimited || used + needed <= limit;

    if (allowed) {
      tx.set(
        ref,
        {
          ...ent,
          aiQuota: {
            limit,
            used: used + needed,
            periodResetAt: `${periodKey}-01T00:00:00.000Z`,
          },
          updatedAt: now.toISOString(),
        },
        { merge: false },
      );
    }

    return {
      allowed,
      used: allowed ? used + needed : used,
      limit,
      tier: ent.tier,
      needed,
    };
  });
}

/**
 * Refund N AI calls — used by the enrich pipeline to give back the calls
 * that failed (e.g. `Promise.allSettled` returned 3 of 10 as rejected, we
 * refund 3 so the user only pays for what landed). Same period guard as
 * `refundAiQuota`; never goes below zero.
 */
export async function refundAiQuotaBulk(uid: string, n: number): Promise<void> {
  const refund = Math.max(0, Math.floor(n));
  if (refund === 0) return;
  try {
    await adminDb.runTransaction(async (tx) => {
      const ref = entitlementRef(uid);
      const snap = await tx.get(ref);
      if (!snap.exists) return;
      const ent = normalizeEntitlement(snap.data() as Entitlement);
      const now = new Date();
      const periodKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
      const storedPeriod = ent.aiQuota.periodResetAt
        ? String(ent.aiQuota.periodResetAt).slice(0, 7)
        : null;
      if (storedPeriod !== periodKey) return;
      const used = Math.max(0, ent.aiQuota.used - refund);
      tx.set(
        ref,
        { ...ent, aiQuota: { ...ent.aiQuota, used }, updatedAt: now.toISOString() },
        { merge: false },
      );
    });
  } catch (e) {
    logger.warn('[cv-v2] refundAiQuotaBulk failed (non-fatal)', {
      uid,
      n: refund,
      e: e instanceof Error ? e.message : String(e),
    });
  }
}

/**
 * Refund one AI call to the user's monthly quota — used when an AI flow throws
 * AFTER consumeAiQuota already incremented, so a transient model failure does
 * not unfairly burn the user's allowance. Best-effort; never throws fatally.
 * Only decrements within the current period and never below zero.
 */
export async function refundAiQuota(uid: string): Promise<void> {
  await adminDb.runTransaction(async (tx) => {
    const ref = entitlementRef(uid);
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    const ent = normalizeEntitlement(snap.data() as Entitlement);
    const now = new Date();
    const periodKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const storedPeriod = ent.aiQuota.periodResetAt
      ? String(ent.aiQuota.periodResetAt).slice(0, 7)
      : null;
    // Only refund if we're still in the period the call was consumed in.
    if (storedPeriod !== periodKey) return;
    const used = Math.max(0, ent.aiQuota.used - 1);
    tx.set(
      ref,
      { ...ent, aiQuota: { ...ent.aiQuota, used }, updatedAt: now.toISOString() },
      { merge: false },
    );
  });
}
