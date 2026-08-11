/**
 * ONE shared metric detector for the whole cv-v2 quality stack.
 *
 * Before this module the ATS scorer (ats-score/rules.ts) and the Quality linter
 * (lint/bullet-quality.ts) each carried their OWN "does this bullet have a
 * measurable outcome?" regex list, plus a third Arabic-digit normalizer in
 * mena/rules.ts. The two metric lists had silently drifted — the linter missed
 * Arabic percent (٪), the دولار/ريال currency words, and the "10+" growth
 * pattern that the scorer caught — so the ATS score and the Quality panel could
 * disagree on the exact same bullet. This is the single source of truth: import
 * `hasMetric` / `toAsciiDigits` everywhere instead of re-declaring them.
 *
 * A bullet counts as "quantified" only when it carries a genuine measurable
 * signal, NOT any stray digit (dates, version numbers, "Windows 10" must not
 * false-positive). Accepted signals:
 *   - percentage                       "18%", "٣٠٪"
 *   - currency (symbol or code)        "$2M", "5K SAR", "ريال"
 *   - count/multiplier + scale word    "5,000 customers", "3x", "20 عميل"
 *   - explicit time span               "in 6 months", "خلال 3 أشهر"
 *   - "+N" growth pattern              "10+"
 *   - any ≥3-digit number              "1,200", but NOT a bare 4-digit year
 */

const AR_INDIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const FA_INDIC_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/** Normalize Arabic-Indic / Persian digits to ASCII so the ASCII-\d patterns
 *  match a metric written in an Arabic-only CV (e.g. "٤٠٪", "٥٠٠ عميل"). */
export function toAsciiDigits(s: string): string {
  return s.replace(/[٠-٩۰-۹]/g, (d) => {
    const ai = AR_INDIC_DIGITS.indexOf(d);
    if (ai >= 0) return String(ai);
    const fi = FA_INDIC_DIGITS.indexOf(d);
    return fi >= 0 ? String(fi) : d;
  });
}

/** Shared quantification target: the fraction of bullets that should carry a
 *  metric. Both the ATS quantification rule (full marks at this ratio) and the
 *  Quality panel's aggregate warning (warns below it) read THIS constant, so
 *  the two panels can never give contradictory advice (they used to say 50%
 *  and 70% for the same CV). */
export const QUANTIFIED_BULLETS_TARGET = 0.6;

/** The canonical metric-signal pattern set (the superset of what the scorer and
 *  linter previously carried separately).
 *
 *  NOTE on boundaries: JS `\b` is ASCII-only — it NEVER matches adjacent to an
 *  Arabic letter, so `ألف\b` / `\bخلال` were dead patterns (every Arabic-only
 *  metric silently failed). Alternations containing Arabic words use Unicode
 *  lookarounds `(?<![\p{L}\p{N}])` / `(?![\p{L}\p{N}])` with the `u` flag
 *  instead — the same technique the JD keyword matcher in ats-score/rules.ts
 *  uses. Pure-ASCII alternations keep `\b`. */
export const METRIC_PATTERNS: readonly RegExp[] = [
  /\d+\s*[%٪]/u, // 18%, ٣٠٪
  /[$€£¥﷼]\s?\d/u, // $2M, ﷼5K
  /\b(?:SAR|AED|EGP|USD|EUR)\b/iu, // currency codes
  /\d+[\d,.]*\s*(?:k|m|b|million|billion|thousand|ألف|مليون|مليار|دولار|ريال)(?![\p{L}\p{N}])/iu, // 5K, 2M, 5 ألف, 3 مليون
  /(?<![\p{L}\p{N}])\d{2,}\s*(?:customers?|clients?|users?|employees?|orders?|deals?|projects?|عميل|عملاء|مستخدم|موظف|مشروع)(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:in|over|within|during|خلال|في|على مدى)\s+\d+\s*(?:days?|weeks?|months?|years?|أيام|أسابيع|أشهر|شهر|سنة|سنوات)(?![\p{L}\p{N}])/iu,
  /\b\d+\s*x\b|\bx\s*\d+\b/iu, // 3x, x3
  /\d+\s*\+/u, // 10+
  /\b(?!(?:19|20)\d{2}\b)\d{3,}\b/u, // ≥3-digit number, but NOT a bare 4-digit year (1900-2099)
];

/** True when the given text carries at least one real metric signal. Handles
 *  Arabic-Indic digits by normalizing first. */
export function hasMetric(text: string): boolean {
  const norm = toAsciiDigits(text);
  return METRIC_PATTERNS.some((p) => p.test(norm));
}
