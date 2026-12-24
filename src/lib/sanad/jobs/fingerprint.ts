/**
 * Job identity for de-duplication, ported from docs/sanad/reference/fingerprint.ts with two
 * fixes found in the audit (AUDIT.md §E8):
 *
 *  1. Confidential posts were keyed on `source + sourceJobId`. Moderator pastes have no
 *     sourceJobId, so the same confidential post pasted twice became two jobs and broke the
 *     3-customers-per-job cap. Here they key on the apply email + title + city.
 *  2. Time was baked into the hash (ISO week of the post or capture date), so two captures on
 *     either side of a week boundary never merged. The fingerprint is now time-free; the
 *     "same job again" window is applied when looking it up (`DUPLICATE_WINDOW_DAYS`).
 *
 * Cross-language duplicates ("Accountant" vs «محاسب») are still not caught; the 60-day
 * re-apply rule per company (G6) is the second safety net.
 */
import { createHash } from 'node:crypto';
import { normalizeText as normalizeArabicText } from '@/lib/funnel/arabic';
import { normalizeEmail } from './verify';

/** A post with the same fingerprint captured within this many days is a duplicate. */
export const DUPLICATE_WINDOW_DAYS = 30;

export function normalizeKeyText(s: string): string {
  return normalizeArabicText(s.normalize('NFKC'))
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Legal-form words and generic nouns that differ between pastes of the same employer.
const COMPANY_NOISE = [
  'llc', 'l l c', 'ltd', 'limited', 'inc', 'co', 'company', 'corp', 'corporation', 'group',
  'holding', 'holdings', 'sae', 's a e', 'fze', 'fzco', 'fz llc', 'wll', 'w l l', 'est',
  'شركة', 'مؤسسة', 'مجموعة', 'القابضة', 'ش م م', 'ذ م م', 'المحدودة', 'ش م ع', 'للتجارة',
].map(normalizeKeyText);

const CONFIDENTIAL_MARKERS = [
  'confidential', 'undisclosed', 'leading company', 'well known company', 'reputable company',
  'our client', 'شركة كبرى', 'شركة رائدة', 'شركة سرية', 'جهة سرية', 'كبرى الشركات',
  // What local boards print where the employer should be (2026-12-24): one name for every nameless ad of the country.
  'غير معلن', 'غير معلنة', 'غير مذكور', 'غير محدد', 'not disclosed', 'not mentioned',
].map(normalizeKeyText);

export function normalizeCompany(name: string | null | undefined): { key: string | null; confidential: boolean } {
  let n = ` ${normalizeKeyText(name ?? '')} `;
  if (n.trim() === '' || CONFIDENTIAL_MARKERS.some((m) => n.includes(` ${m} `) || n.trim() === m)) {
    return { key: null, confidential: true };
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const w of COMPANY_NOISE) {
      const next = n.replace(` ${w} `, ' ');
      if (next !== n) {
        n = next;
        changed = true;
      }
    }
  }
  const key = n.replace(/(^| )ال(?=\p{L})/gu, '$1').trim(); // «المراعي» == «مراعي»
  return key ? { key, confidential: false } : { key: null, confidential: true };
}

export interface SanadPostingIdentity {
  employer: string | null;
  /** The parser's own confidential flag; a confidential-looking employer name also counts. */
  confidential: boolean;
  role: string;
  city: string | null;
  applyEmail: string | null;
  /** Used only when there is neither an employer nor an apply email. */
  rawText: string;
}

const sha = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

export function jobFingerprint(p: SanadPostingIdentity): string {
  const company = normalizeCompany(p.confidential ? null : p.employer);
  const title = normalizeKeyText(p.role);
  const city = normalizeKeyText(p.city ?? '');
  if (!company.confidential) return sha(['v2', company.key, title, 'EG', city]);
  if (p.applyEmail) return sha(['v2-conf', normalizeEmail(p.applyEmail), title, city]);
  // No employer, no email: only an exact re-paste can be recognised.
  return sha(['v2-raw', normalizeKeyText(p.rawText)]);
}
