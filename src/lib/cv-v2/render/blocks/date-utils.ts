/**
 * Date formatting for CV blocks.
 *
 * Dates stored as "YYYY-MM" strings in Profile. This module formats them for
 * display, respecting language.
 *
 * Bidi note: when dates are rendered inside an RTL document, mixing Latin digits
 * with Arabic context confuses the bidi algorithm — the result is reversed
 * fragments ("Fᵐ02 31'E" instead of "Mar 2022 — Present"). Two fixes applied:
 *   1. Convert Latin digits to Arabic-Indic digits when language is 'ar'.
 *   2. Use en-dash (–) instead of em-dash (—) — em-dash isn't reliably mapped
 *      in the Cairo TTF and falls back to a placeholder glyph.
 */

const MONTH_NAMES_EN = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

const MONTH_NAMES_AR = [
  'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
];

const ARABIC_INDIC_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];

export function toArabicIndic(value: string): string {
  return value.replace(/[0-9]/g, (d) => ARABIC_INDIC_DIGITS[parseInt(d, 10)]);
}

export function formatMonthYear(value: string, language: 'ar' | 'en'): string {
  if (!value) return '';
  const match = /^(\d{4})-(\d{1,2})/.exec(value);
  // Bare year (or any non-YYYY-MM value): still localize digits for Arabic so a
  // year-only date like "2019" renders "٢٠١٩", not Latin digits in an Arabic CV.
  if (!match) return language === 'ar' ? toArabicIndic(value) : value;
  const year = match[1];
  const monthIdx = parseInt(match[2], 10) - 1;
  const yearDisplay = language === 'ar' ? toArabicIndic(year) : year;
  // Out-of-range month (e.g. "2024-13") — fall back to the bare year, but
  // still in localized digits: an Arabic CV must never show Latin "2024".
  if (monthIdx < 0 || monthIdx > 11) return yearDisplay;
  const months = language === 'ar' ? MONTH_NAMES_AR : MONTH_NAMES_EN;
  return `${months[monthIdx]} ${yearDisplay}`;
}

const PRESENT = { ar: 'حتى الآن', en: 'Present' };

function isNullish(s: string | null | undefined): boolean {
  if (s == null) return true;
  const t = String(s).trim().toLowerCase();
  return t === '' || t === 'null' || t === 'undefined';
}

/**
 * Format a date range. "Present" is ONLY substituted when isCurrent is set —
 * a past education entry whose end year is missing should just show the
 * start year (the old "2000 – Present" rendering was a bug). Also tolerant
 * of the literal strings "null"/"undefined" that AI imports sometimes leak
 * into raw-string fields.
 */
export function formatDateRange(
  startDate: string,
  endDate: string,
  isCurrent: boolean,
  language: 'ar' | 'en'
): string {
  const start = isNullish(startDate) ? '' : formatMonthYear(startDate, language);
  if (!start) return '';
  if (isCurrent) return `${start} – ${PRESENT[language]}`;
  if (isNullish(endDate)) return start;
  const end = formatMonthYear(endDate, language);
  if (!end) return start;
  return `${start} – ${end}`;
}

/** Strict "YYYY-MM" parse (tolerates trailing "-DD"). Null when unparsable. */
function parseYearMonth(value: string | null | undefined): { year: number; month: number } | null {
  if (isNullish(value)) return null;
  const match = /^(\d{4})-(\d{1,2})/.exec(String(value).trim());
  if (!match) return null;
  const month = parseInt(match[2], 10);
  if (month < 1 || month > 12) return null;
  return { year: parseInt(match[1], 10), month };
}

/** Arabic year count with correct plural class (1 / 2 / 3-10 / 11+). */
function arabicYears(n: number): string {
  if (n === 1) return 'سنة';
  if (n === 2) return 'سنتان';
  if (n <= 10) return `${toArabicIndic(String(n))} سنوات`;
  return `${toArabicIndic(String(n))} سنة`;
}

/** Arabic month count with correct plural class (1 / 2 / 3-10 / 11+). */
function arabicMonths(n: number): string {
  if (n === 1) return 'شهر';
  if (n === 2) return 'شهران';
  if (n <= 10) return `${toArabicIndic(String(n))} أشهر`;
  return `${toArabicIndic(String(n))} شهرًا`;
}

/**
 * Tenure duration for an experience entry — the "(4 yrs 3 mos)" /
 * "(٤ سنوات و٣ أشهر)" suffix appended to the date range line.
 *
 * Dates are month-granularity "YYYY-MM" strings, so the duration is a whole
 * month count (end − start, exclusive — Mar 2020 → Jun 2024 = 51 mos =
 * "4 yrs 3 mos"). `isCurrent` substitutes the current month as the end;
 * `new Date()` is safe here — at month granularity a client/server hydration
 * divergence would require rendering exactly across a month boundary.
 *
 * Returns '' when the start (or a needed end) is missing/unparsable, or when
 * the duration is ≤ 0 — the caller then shows the bare date range unchanged.
 * Arabic uses Arabic-Indic digits (same convention as formatMonthYear) and
 * the grammatical plural classes: 1 سنة/شهر · 2 سنتان/شهران ·
 * 3-10 سنوات/أشهر · 11+ سنة/شهرًا.
 */
export function formatTenure(
  startDate: string,
  endDate: string | undefined,
  isCurrent: boolean,
  lang: 'ar' | 'en'
): string {
  const start = parseYearMonth(startDate);
  if (!start) return '';
  let end: { year: number; month: number } | null;
  if (isCurrent) {
    const now = new Date();
    end = { year: now.getFullYear(), month: now.getMonth() + 1 };
  } else {
    end = parseYearMonth(endDate);
  }
  if (!end) return '';

  const totalMonths = (end.year - start.year) * 12 + (end.month - start.month);
  if (totalMonths <= 0) return '';
  const years = Math.floor(totalMonths / 12);
  const months = totalMonths % 12;

  if (lang === 'ar') {
    if (years === 0) return arabicMonths(months);
    if (months === 0) return arabicYears(years);
    return `${arabicYears(years)} و${arabicMonths(months)}`;
  }

  const yearsPart = years > 0 ? `${years} ${years === 1 ? 'yr' : 'yrs'}` : '';
  const monthsPart = months > 0 ? `${months} ${months === 1 ? 'mo' : 'mos'}` : '';
  if (years === 0) return monthsPart;
  return monthsPart ? `${yearsPart} ${monthsPart}` : yearsPart;
}
