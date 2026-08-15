/**
 * Arabic count phrases — Arabic plurals are NOT "N + plural noun":
 *   1    → singular with واحدة/واحد ("ملاحظة واحدة")
 *   2    → dual ("ملاحظتان")
 *   3–10 → N + broken plural ("٥ ملاحظات")
 *   11+  → N + singular ("١٥ ملاحظة")
 * The old string interpolation produced "1 ملاحظات" which reads broken to
 * every native speaker. Generic over the noun forms so any counted label
 * (notices, edits, fields…) can reuse it.
 */
export interface ArabicNounForms {
  /** Full "exactly one" phrase, e.g. "ملاحظة واحدة". */
  one: string;
  /** Dual form, e.g. "ملاحظتان". */
  two: string;
  /** Broken plural used for 3–10 (and 0), e.g. "ملاحظات". */
  few: string;
  /** Singular used after 11+, e.g. "ملاحظة". */
  many: string;
}

export function formatArabicCount(n: number, forms: ArabicNounForms): string {
  if (n === 1) return forms.one;
  if (n === 2) return forms.two;
  if (n >= 3 && n <= 10) return `${n} ${forms.few}`;
  // 0 and 11+ — Arabic uses the plural for 0 and the singular for 11+.
  if (n === 0) return `0 ${forms.few}`;
  return `${n} ${forms.many}`;
}

/** "N ملاحظات" done right — AI-strip badges + anywhere notice counts render. */
export function formatArNotices(n: number): string {
  return formatArabicCount(n, {
    one: 'ملاحظة واحدة',
    two: 'ملاحظتان',
    few: 'ملاحظات',
    many: 'ملاحظة',
  });
}
