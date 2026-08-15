/**
 * cv-v2 pricing — single source of truth for both DISPLAY and the server
 * route (/api/cv-v2/upgrade reads CV_V2_PRICES from here).
 *
 * DEV pricing: a flat 10 EGP override that makes Kashier flows cheap to
 * exercise on localhost and preview deploys. It is HARD-DISABLED in
 * production (Vercel sets VERCEL_ENV === 'production' on the prod
 * deployment) so a real user on cveeez.net is always charged the real
 * tier price, even if someone forgets to flip the override before pushing.
 * This guard caught a CRITICAL bug from the security audit: 10 EGP was
 * leaking to production for every paid upgrade.
 */

const RAW_DEV_PRICE = 10; // EGP
const IS_PROD_RUNTIME =
  process.env.VERCEL_ENV === 'production' ||
  process.env.NODE_ENV === 'production';

export const DEV_FLAT_PRICE: number | null = IS_PROD_RUNTIME ? null : RAW_DEV_PRICE;

// Founder-set launch pricing (2026-07-18): Pro 90/mo, Business 300/mo,
// single-CV unlock 50. Annual keeps the ~20%-off convention (860 vs 1080,
// 2880 vs 3600).
const REAL = {
  proMonthly: 90,
  proAnnual: 860,
  businessMonthly: 300,
  businessAnnual: 2880,
  perCv: 50,
  // Bundle (2026-05-28) — CV Pro (950/yr) + Portfolio Pro (1200/yr) = 2150
  // separately; the Bundle is 1499/yr (~30% off the sum). Annual-only; no
  // monthly option because the value math only works on the yearly horizon.
  // NOTE: this MUST match PLANS.bundle.price.annual in src/lib/pricing/plans.ts
  // (the marketing page reads that one). The old value 200 was a stale typo
  // that made the server CHARGE 200 while the page DISPLAYED 1499 — a revenue
  // leak fixed 2026-06-27.
  bundleAnnual: 1499,
  // Per-portfolio price for Bundle subscribers when they create a 2nd /
  // 3rd / Nth portfolio. Enforced server-side in /api/portfolio/publish.
  bundlePerExtraPortfolio: 70,
};

function p(real: number): number {
  return DEV_FLAT_PRICE ?? real;
}

// Object.freeze + `as const` so no imported module — server OR client — can
// accidentally mutate the published prices. Even a stray
// `CV_V2_PRICES.pro.monthly = 1` would otherwise update every reader of this
// module within the process.
export const CV_V2_PRICES = Object.freeze({
  pro: Object.freeze({ monthly: p(REAL.proMonthly), annual: p(REAL.proAnnual) }),
  business: Object.freeze({ monthly: p(REAL.businessMonthly), annual: p(REAL.businessAnnual) }),
  bundle: Object.freeze({
    annual: p(REAL.bundleAnnual),
    perExtraPortfolio: p(REAL.bundlePerExtraPortfolio),
  }),
  perCv: p(REAL.perCv),
}) as {
  readonly pro: { readonly monthly: number; readonly annual: number };
  readonly business: { readonly monthly: number; readonly annual: number };
  readonly bundle: { readonly annual: number; readonly perExtraPortfolio: number };
  readonly perCv: number;
};

/** True when the temporary dev price is active (used to show a notice). */
export const IS_DEV_PRICING = DEV_FLAT_PRICE !== null;
