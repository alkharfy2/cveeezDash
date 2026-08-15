/**
 * cv-v2 entitlements schema.
 *
 * Encodes which features a user can use and what their quotas are. Designed
 * so adding a new gated feature = adding one key here + one call site —
 * no schema migration, no breaking change.
 *
 * Default for new users: FREE tier with permissive limits (so current users
 * see no change). Pricing/tier rules live in `defaultEntitlement()` below.
 *
 * Tier upgrade flow (when product decides pricing):
 *   1. User completes payment via Kashier
 *   2. /api/kashier/verify-payment writes { tier: 'pro', features.*: ... }
 *      to /users/{uid}/cv-v2-entitlements/main
 *   3. Editor refetches via useEntitlement and unlocks the feature
 */

import { z } from 'zod';

// Bundle (2026-05-28): a fourth tier combining Pro CV + Pro Portfolio at
// 200 EGP/year (vs ~1050 separately). Lives between Pro and Business in
// value terms — same CV features as Pro, all Portfolio features unlocked
// like Business, AND a per-portfolio discount (70 EGP instead of 100)
// for additional portfolios after the first.
export const TierSchema = z.enum(['free', 'pro', 'business', 'bundle']);
export type Tier = z.infer<typeof TierSchema>;

/** Every gateable feature in cv-v2. Names match what the UI calls them. */
export const FeatureKeySchema = z.enum([
  'ai_summary',
  'ai_bullet_enhance',
  'ai_translate',
  'ai_audit',
  'ai_cover_letter',
  'ai_ats_match',
  'ai_skills_suggest',
  // Conversational editor ("اكتب اللي عايزه") — one AI call interprets a
  // free-text instruction into targeted edit operations the user reviews +
  // applies. Paid (Pro+) like the other AI tools.
  'ai_command_edit',
  // Phase 26: one-click enrichment orchestrator — runs summary + bullet
  // enhance + skill suggest in a single pass. Gated separately from the
  // individual flows because one click can consume ~8–14 quota calls.
  // Pro+ only by default (the per-tool flows stay open for Free).
  'ai_enrich',
  'pdf_import',
  'pdf_no_watermark',
  'version_history',
  'cover_letter_save',
  'bulk_export',
  'custom_presets',
  'premium_templates',
  // Phase 25: DOCX/Word export. Free tier gets 1/day (enough to test +
  // submit one application); Pro+ unlimited. The 1/day quota is enforced
  // by the rate limiter on /api/cv-v2/export-docx, not by this flag —
  // this flag is just "feature unlocked at all".
  'docx_export',
  // ── Portfolio gates (added 2026-05-27, Phase 2 of portfolio rebuild) ──
  // ADR-01: extend the same entitlement system rather than build a
  // parallel one. Keys are namespaced `portfolio_*` to keep grep-ability
  // and avoid collision with CV flags.
  'portfolio_publish',         // Subdomain publishing. Free: false, Pro: true.
  'portfolio_ai_full',         // Full AI generation (50 EGP wedge stays for Free as pay-per-use).
  'portfolio_premium_templates', // 9 of the 15 templates gated Pro+.
  'portfolio_custom_domain',   // Bundle plan only — bring-your-own-domain.
  'portfolio_remove_branding', // Hide the Cveeez badge in the footer.
  'portfolio_video_export',    // Remotion-rendered teaser video for socials.
]);
export type FeatureKey = z.infer<typeof FeatureKeySchema>;

/**
 * Free-tier monthly AI-call allowance. This ONE bucket is shared across every
 * AI feature (summary, bullet enhance, translate, skills suggest, plus the
 * portfolio coach / onboarding / voice flows). The old value of 3 was
 * unusable — a single CV needs more than 3 AI touches — so users hit
 * "Monthly AI limit reached" almost immediately. The real paid wedge is the
 * lifetime download cap, not AI starvation, so this can be generous while Pro
 * (100/mo) still offers meaningfully more for power users.
 */
export const FREE_AI_MONTHLY_LIMIT = 25;

/** Quota for monthly-budgeted features (e.g. AI calls). */
export const QuotaSchema = z.object({
  limit: z.number(),                  // -1 = unlimited
  used: z.number().default(0),        // resets monthly via cron OR on first call past period
  periodResetAt: z.string().optional(),
});
export type Quota = z.infer<typeof QuotaSchema>;

export const EntitlementSchema = z.object({
  id: z.string().default('main'),
  userId: z.string(),
  tier: TierSchema.default('free'),
  /** Per-feature: true = allowed, false = blocked, missing = use defaultEntitlement() */
  features: z.record(FeatureKeySchema, z.boolean()).default({}),
  /** Monthly call quota for any AI feature. -1 = unlimited. */
  aiQuota: QuotaSchema.default({ limit: -1, used: 0 }),
  /**
   * Lifetime download quota for the Free tier — caps watermarked exports so
   * the value-prop steers the user toward Pro after they've tried the
   * product. Pro/Business carry `limit: -1` (unlimited). Used by
   * /api/cv-v2/render-pdf and /api/cv-v2/export-docx; unlike aiQuota this
   * is NOT monthly-resetting (intentional — the free 3 is "lifetime per
   * account" so churning accounts to dodge the cap costs the user
   * real signup friction).
   */
  downloadsQuota: QuotaSchema.default({ limit: 3, used: 0 }),
  /** ISO timestamp when the current tier expires (for trials / annual plans). */
  expiresAt: z.string().optional(),
  /**
   * Billing cycle of the active paid tier ('monthly' | 'annual'). Persisted so
   * proration/renewal math (lib/cv-v2/proration.ts via the upgrade route) does
   * not have to *infer* the cycle from (expiresAt - updatedAt) — that inference
   * misreads a stacked monthly renewal (whose remaining days exceed 90) as
   * annual. Optional for backward-compat with docs written before this field.
   */
  cycle: z.enum(['monthly', 'annual']).optional(),
  /**
   * Bundle one-shot marker (2026-05-28): true once the Bundle subscriber
   * has consumed their single included free portfolio publish. Gates the
   * "first portfolio free" perk by a permanent flag rather than by counting
   * currently-published portfolios — otherwise a user could unpublish or
   * delete portfolio #1 and re-publish for free indefinitely. Resets only
   * when a fresh Bundle subscription is granted (upgradeUserToTier writes a
   * clean entitlement with the flag absent).
   */
  bundleFirstPortfolioUsed: z.boolean().optional(),
  updatedAt: z.string(),
});
export type Entitlement = z.infer<typeof EntitlementSchema>;

/**
 * The default entitlement for a brand-new user / anonymous session — the
 * FREE tier. Model (2026-06-27 — AI is paid):
 *   - NO AI tools (all gated → paid). Free building is fully manual.
 *   - PDF download includes a small watermark, capped at 3 lifetime exports.
 *   - The 49 EGP single-CV unlock removes the watermark + cap for ONE CV
 *     (still no AI — that's the cheap manual path).
 *
 * For paid users, /api/cv-v2/upgrade writes Pro / Business overrides to
 * /users/{uid}/cv-v2-entitlements/main with all features true (incl. AI) and
 * a higher (or unlimited) quota.
 */
export function defaultEntitlement(userId: string): Entitlement {
  return {
    id: 'main',
    userId,
    tier: 'free',
    features: {
      // ── AI is a PAID feature (2026-06-27 repositioning) ──
      // The cheap path — Free build + the 49 EGP single-CV unlock — is
      // MANUAL: pick a template, fill the fields, download. All AI tools
      // (summary, bullet enhance, translate, skills suggest, audit, cover
      // letter, JD match, enrich) require a paid subscription. This makes
      // the 50 EGP tier genuinely "no AI" and makes AI the clear reason to
      // subscribe. Portfolio AI is gated separately (portfolio_ai_full +
      // wallet pay-per-use) and is unaffected.
      ai_summary: false,
      ai_bullet_enhance: false,
      ai_translate: false,
      ai_skills_suggest: false,

      // ── Gated (Pro+) ──
      ai_audit: false,
      ai_cover_letter: false,
      ai_ats_match: false,
      ai_command_edit: false,
      ai_enrich: false,
      pdf_import: false,
      pdf_no_watermark: false,
      version_history: false,
      cover_letter_save: false,
      bulk_export: false,
      custom_presets: false,
      premium_templates: false,
      // DOCX export: Free tier IS allowed at the feature level — the
      // 1/day cap is the actual gate (enforced by the rate limiter on
      // the export route). Pro+ has unlimited.
      docx_export: true,
      // Portfolio (Free):
      // - Cannot publish on subdomain (read-only draft).
      // - AI generation still allowed as pay-per-use (50 EGP via wallet)
      //   so the wedge that converts to paid stays open.
      // - Limited to 6 free templates (Minimal/Creative/Developer/etc.).
      portfolio_publish: false,
      portfolio_ai_full: false,
      portfolio_premium_templates: false,
      portfolio_custom_domain: false,
      portfolio_remove_branding: false,
      portfolio_video_export: false,
    },
    // Monthly AI calls for Free; resets at the first day of the next month
    // (computed server-side when /api/cv-v2/ai-quota is hit).
    aiQuota: { limit: FREE_AI_MONTHLY_LIMIT, used: 0 },
    // 3 lifetime watermarked downloads on Free. Counter is incremented
    // server-side after every successful render-pdf / export-docx; once
    // it hits 3 the next download attempt returns 402 with code
    // `free_download_limit_exceeded`. Pro/Business override to -1.
    downloadsQuota: { limit: 3, used: 0 },
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Pro tier entitlement — what /api/cv-v2/upgrade writes after a successful
 * Kashier payment.
 */
export function proEntitlement(userId: string, expiresAt?: string, cycle?: 'monthly' | 'annual'): Entitlement {
  return {
    id: 'main',
    userId,
    tier: 'pro',
    features: {
      ai_summary: true,
      ai_bullet_enhance: true,
      ai_translate: true,
      ai_skills_suggest: true,
      ai_audit: true,
      ai_cover_letter: true,
      ai_ats_match: true,
      ai_command_edit: true,
      ai_enrich: true,
      pdf_import: true,
      pdf_no_watermark: true,
      version_history: true,
      cover_letter_save: true,
      bulk_export: false,    // Business only
      custom_presets: false, // Business only
      premium_templates: true,
      docx_export: true,
      // Portfolio (Pro): publishing + premium templates + AI full + branding
      // removal. Custom domain stays Bundle/Business only — it's the Bundle
      // hero plan's main wedge.
      portfolio_publish: true,
      portfolio_ai_full: true,
      portfolio_premium_templates: true,
      portfolio_custom_domain: false,
      portfolio_remove_branding: true,
      portfolio_video_export: true,
    },
    aiQuota: { limit: 100, used: 0 },
    downloadsQuota: { limit: -1, used: 0 },
    expiresAt,
    cycle,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Business tier entitlement — everything unlocked + bulk + custom presets,
 * unlimited AI quota.
 */
export function businessEntitlement(userId: string, expiresAt?: string, cycle?: 'monthly' | 'annual'): Entitlement {
  return {
    id: 'main',
    userId,
    tier: 'business',
    features: {
      ai_summary: true,
      ai_bullet_enhance: true,
      ai_translate: true,
      ai_skills_suggest: true,
      ai_audit: true,
      ai_cover_letter: true,
      ai_ats_match: true,
      ai_command_edit: true,
      ai_enrich: true,
      pdf_import: true,
      pdf_no_watermark: true,
      version_history: true,
      cover_letter_save: true,
      bulk_export: true,
      custom_presets: true,
      premium_templates: true,
      docx_export: true,
      // Portfolio (Business / Bundle): everything unlocked including custom
      // domain — this is the differentiator that justifies the Bundle plan.
      portfolio_publish: true,
      portfolio_ai_full: true,
      portfolio_premium_templates: true,
      portfolio_custom_domain: true,
      portfolio_remove_branding: true,
      portfolio_video_export: true,
    },
    aiQuota: { limit: -1, used: 0 },
    downloadsQuota: { limit: -1, used: 0 },
    expiresAt,
    cycle,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Bundle tier entitlement — Pro-level CV features (100 AI calls/mo, no
 * Business-only bulk export) combined with full Portfolio features
 * including custom_domain. Wedge: 200 EGP/year (vs ~1050 separately)
 * plus 70 EGP/year per additional portfolio (vs 100 standalone) —
 * enforced in /api/portfolio/publish via `isBundleSubscriber()`.
 */
export function bundleEntitlement(userId: string, expiresAt?: string, cycle?: 'monthly' | 'annual'): Entitlement {
  return {
    id: 'main',
    userId,
    tier: 'bundle',
    features: {
      // CV — same as Pro
      ai_summary: true,
      ai_bullet_enhance: true,
      ai_translate: true,
      ai_skills_suggest: true,
      ai_audit: true,
      ai_cover_letter: true,
      ai_ats_match: true,
      ai_command_edit: true,
      ai_enrich: true,
      pdf_import: true,
      pdf_no_watermark: true,
      version_history: true,
      cover_letter_save: true,
      bulk_export: false,    // Business only
      custom_presets: false, // Business only
      premium_templates: true,
      docx_export: true,
      // Portfolio — all unlocked including custom_domain (the wedge that
      // makes Bundle worth more than buying Pro CV + Pro Portfolio
      // separately).
      portfolio_publish: true,
      portfolio_ai_full: true,
      portfolio_premium_templates: true,
      portfolio_custom_domain: true,
      portfolio_remove_branding: true,
      portfolio_video_export: true,
    },
    aiQuota: { limit: 100, used: 0 },
    downloadsQuota: { limit: -1, used: 0 },
    expiresAt,
    cycle,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Normalize a loaded entitlement at every load site (server + client). Paid
 * tiers are untouched. For the FREE tier we re-apply the current defaults so:
 *  - aiQuota.limit reflects the CURRENT FREE_AI_MONTHLY_LIMIT, and
 *  - the FEATURE MAP matches today's free model. This is the migration for the
 *    2026-06-27 "AI is paid" repositioning: Free-tier docs persisted BEFORE the
 *    flip still carry stale ai_* = true flags (the consume/refund writers wrote
 *    the then-default features map with merge:false). Free users never hold
 *    custom grants, so overlaying the current free defaults closes that gap.
 *    The consume/refund writers in cv-v2-entitlements-server.ts ALSO normalize
 *    the doc they read before re-persisting it (merge:false), so the corrected
 *    map is written to disk on the next write — durable, not a per-read overlay.
 *    NOTE: this read-time normalization is what actually enforces the paid-AI
 *    model for stale docs; do NOT remove or bypass it in any new read path.
 */
export function normalizeEntitlement(ent: Entitlement): Entitlement {
  // SECURITY (2026-06-30): enforce expiry at READ time, not only via the daily
  // tier-expiry cron. Without this, a Pro/Business/Bundle user whose
  // subscription lapsed kept FULL paid access (AI quota, watermark-free
  // unlimited downloads, premium templates, portfolio publish) for up to ~24h
  // until the next cron sweep. Every server gate (loadEntitlementServer +
  // consumeAiQuota/consumeDownload) loads through here, so downgrading an
  // expired paid doc to the free default makes the platform fail-closed within
  // seconds of expiry. A paid doc with NO expiresAt is an intentional lifetime
  // grant and is left untouched. upgradeUserToTier always stamps a FUTURE
  // expiresAt (and stacks renewals on it), so an active subscriber is never
  // wrongly downgraded. The cron still runs to write the audit-trail event.
  if (ent.tier !== 'free' && ent.expiresAt) {
    const expMs = Date.parse(ent.expiresAt);
    if (!Number.isNaN(expMs) && expMs <= Date.now()) {
      return defaultEntitlement(ent.userId);
    }
  }
  if (ent.tier !== 'free') return ent;
  const freeDefaults = defaultEntitlement(ent.userId);
  const limit =
    ent.aiQuota.limit >= 0 && ent.aiQuota.limit < FREE_AI_MONTHLY_LIMIT
      ? FREE_AI_MONTHLY_LIMIT
      : ent.aiQuota.limit;
  return {
    ...ent,
    features: { ...ent.features, ...freeDefaults.features },
    aiQuota: { ...ent.aiQuota, limit },
  };
}

/** Returns true if the user is allowed to use the feature. */
export function isFeatureAllowed(ent: Entitlement | null, key: FeatureKey): boolean {
  if (!ent) return true; // Anonymous / not loaded yet → default-allow
  return ent.features[key] !== false;
}

/** Returns true if the user has remaining AI calls in their quota. */
export function hasAiQuota(ent: Entitlement | null): boolean {
  if (!ent) return true;
  if (ent.aiQuota.limit < 0) return true;
  return ent.aiQuota.used < ent.aiQuota.limit;
}

/**
 * Ordinal rank for comparing tiers in the UI (deciding upgrade vs downgrade vs
 * "you already have this"). Bundle sits at the SAME rank as Pro on the CV axis
 * — it's Pro-level CV features plus the full Portfolio, so on the CV pricing
 * ladder bundle ⊇ pro. Keep this in sync with proration's TIER_RANK (which is
 * free/pro/business-only because the charge flow never targets bundle here).
 */
export const TIER_ORDER: Record<Tier, number> = { free: 0, pro: 1, bundle: 1, business: 2 };

/** True for any paying tier (i.e. not the free default). */
export function isPaidTier(tier: Tier): boolean {
  return tier !== 'free';
}

/** Human-facing plan name shown on badges / CTAs. */
export function tierDisplayName(tier: Tier): string {
  switch (tier) {
    case 'business':
      return 'Business';
    case 'bundle':
      return 'Bundle';
    case 'pro':
      return 'Pro';
    default:
      return 'Free';
  }
}
