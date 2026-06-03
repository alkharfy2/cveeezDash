/**
 * Market Configuration — pricing, language, and cultural settings per market.
 *
 * Egypt is the current production market. Saudi is a placeholder for the planned
 * expansion. The detection logic falls back to Egypt when ambiguous, since that
 * is currently the only fully-priced market.
 */

export type Market = 'EG' | 'SA';

export interface ServicePriceRange {
  min: number;
  max: number;
}

export interface MarketCurrency {
  code: 'EGP' | 'SAR';
  arLabel: string;        // عرض للمستخدم (جنيه / ريال)
  shortAr: string;        // ج / ر
}

export interface MarketCulture {
  /** How buyers expect price negotiation to play out. */
  pricingStyle: 'negotiation' | 'value-based';
  /** Greeting variants typical for the market. */
  greetings: string[];
  /** Common keywords used when shoppers compare to alternatives. */
  comparisonSignals: string[];
}

export interface MarketConfig {
  market: Market;
  label: string;
  currency: MarketCurrency;
  culture: MarketCulture;
  services: {
    ats: ServicePriceRange;
    standard: ServicePriceRange;
    linkedin: ServicePriceRange;
    europass: ServicePriceRange;
    portfolio: ServicePriceRange;
    thousand_jobs: ServicePriceRange;
    cv_edit: ServicePriceRange;
    gulf_cv: ServicePriceRange;
  };
  /** Country/dialing-code prefixes used for phone-based detection. */
  phonePrefixes: string[];
  /** Free-text market hint to inject into AI prompts. */
  promptHint: string;
}

export const MARKET_CONFIG: Record<Market, MarketConfig> = {
  EG: {
    market: 'EG',
    label: 'مصر',
    currency: { code: 'EGP', arLabel: 'جنيه', shortAr: 'ج' },
    culture: {
      pricingStyle: 'negotiation',
      greetings: ['السلام عليكم', 'أهلاً', 'مرحبا', 'صباح الخير', 'مساء الخير'],
      comparisonSignals: ['خمسات', 'كافيل', 'فايفر', 'في ناس بـ', 'بـ٥٠', 'بمية جنيه'],
    },
    services: {
      // Official 2026 price list. Ranges span the language/experience
      // variants (1 lang / 2 lang / different lang / +10y experience).
      ats: { min: 250, max: 500 },        // CV ATS + Cover Letter: 250/450/400/500
      standard: { min: 200, max: 500 },   // Standard CV: 200/350/350/500
      linkedin: { min: 500, max: 2000 },  // LinkedIn Personal 500 / Company 2000
      portfolio: { min: 1000, max: 2000 },// Portfolio Personal 1000 / Company 2000
      thousand_jobs: { min: 700, max: 700 }, // تنسيق وتجهيز 10 مواقع توظيف: 700
      // Additional services — official 2026 flat prices (single price, not a range).
      europass: { min: 500, max: 500 },   // Europass CV (European format): 500
      cv_edit: { min: 150, max: 150 },    // CV Edit (edit an existing CV): 150
      gulf_cv: { min: 500, max: 500 },    // Gulf/Saudi dual-language CV (AR+EN same page): 500
    },
    phonePrefixes: ['+20', '20', '0020'],
    promptHint:
      'العميل من السوق المصري — يتوقع تفاوض على السعر، يقارن بأسعار الفريلانسرز، حساس للسعر، يحتاج ضمانات ضد النصب. استخدم اللهجة المصرية العامية.',
  },
  SA: {
    market: 'SA',
    label: 'السعودية',
    currency: { code: 'SAR', arLabel: 'ريال', shortAr: 'ر.س' },
    culture: {
      pricingStyle: 'value-based',
      greetings: ['السلام عليكم', 'حياكم الله', 'هلا والله', 'مرحبا'],
      comparisonSignals: ['ابغى أفضل', 'أبي شي محترف', 'مكاتب ثانية', 'أحسن مكتب'],
    },
    services: {
      // Saudi market: roughly 2.5-3x Egyptian pricing in SAR (rough estimates,
      // need market validation before launch).
      ats: { min: 350, max: 700 },
      standard: { min: 500, max: 900 },
      linkedin: { min: 300, max: 600 },
      europass: { min: 450, max: 800 },
      portfolio: { min: 700, max: 1200 },
      thousand_jobs: { min: 900, max: 1500 },
      cv_edit: { min: 250, max: 500 },
      gulf_cv: { min: 400, max: 800 },
    },
    phonePrefixes: ['+966', '966', '00966'],
    promptHint:
      'العميل من السوق السعودي — يقدّر الجودة والاحترافية أكثر من السعر، يتوقع لغة فصحى أو خليجية محترمة، يهتم بـ Vision 2030 keywords + LinkedIn، Saudization context. ركز على Executive quality.',
  },
};

/**
 * Detect the market from a phone number (in any common format).
 * Falls back to Egypt for ambiguous numbers since that is the live market.
 */
export function detectMarketFromPhone(phone?: string | null): Market {
  if (!phone) return 'EG';
  const normalized = phone.replace(/\s+/g, '');

  for (const [marketKey, config] of Object.entries(MARKET_CONFIG) as [Market, MarketConfig][]) {
    for (const prefix of config.phonePrefixes) {
      if (normalized.startsWith(prefix) || normalized.startsWith(`+${prefix.replace(/^\+/, '')}`)) {
        return marketKey;
      }
    }
  }
  return 'EG';
}

/**
 * Format a price range into the localized currency for prompts/UI.
 */
export function formatPriceRange(range: ServicePriceRange, market: Market): string {
  const cfg = MARKET_CONFIG[market];
  if (range.min === range.max) return `${range.min}${cfg.currency.shortAr}`;
  return `${range.min}-${range.max}${cfg.currency.shortAr}`;
}

/**
 * Build a market-aware pricing block for AI prompts.
 *
 * @deprecated For the live EG market the canonical price knowledge is `PRICING_BLOCK`
 * in `src/lib/pricing-config.ts` (includes bundles, Landing Page, rush, "وظيفتك علينا",
 * and the 20% offers). This helper only covers the base per-service ranges and must NOT
 * be wired into the live prompts as-is — it would drop those packages. Keep only for the
 * future multi-market (SA) experiment.
 */
export function buildPricingBlock(market: Market = 'EG'): string {
  const cfg = MARKET_CONFIG[market];
  return `خدمات الشركة + الأسعار (${cfg.label}):
- سيرة ATS: ${formatPriceRange(cfg.services.ats, market)}
- سيرة Standard: ${formatPriceRange(cfg.services.standard, market)}
- لينكدإن: ${formatPriceRange(cfg.services.linkedin, market)}
- Europass: ${formatPriceRange(cfg.services.europass, market)}
- بورتفوليو: ${formatPriceRange(cfg.services.portfolio, market)}
- تنسيق وتجهيز ١٠ مواقع توظيف: ${formatPriceRange(cfg.services.thousand_jobs, market)}
- تعديل سيرة موجودة: ${formatPriceRange(cfg.services.cv_edit, market)}
- سيرة الخليج (مزدوجة اللغة عربي+إنجليزي — السوق السعودي): ${formatPriceRange(cfg.services.gulf_cv, market)}`;
}

/**
 * Aggregate min/max prices across all services for hallucination-guard
 * to validate AI-generated prices against the active market.
 */
export function getMarketPriceBounds(market: Market): { min: number; max: number } {
  const services = MARKET_CONFIG[market].services;
  let min = Infinity;
  let max = -Infinity;
  for (const range of Object.values(services)) {
    if (range.min < min) min = range.min;
    if (range.max > max) max = range.max;
  }
  return { min, max };
}
