/**
 * Bilingual text — every user-facing text in cveeez 2.0 is bilingual at the data level.
 *
 * Why an object instead of two parallel Profile records:
 *   - Saudi Formal preset renders both languages side-by-side from a single source.
 *   - Editor UI can show "translate to Arabic" / "translate to English" buttons per field.
 *   - No data drift between an ar-CV and en-CV — they share the same Profile.
 *
 * Empty string means "not provided in this language" — render layer falls back to the other
 * language gracefully via pickBilingual().
 */

import { z } from 'zod';

export const BilingualTextSchema = z.object({
  ar: z.string(),
  en: z.string(),
});

export type BilingualText = z.infer<typeof BilingualTextSchema>;

export const blankBilingual = (): BilingualText => ({ ar: '', en: '' });

/** Pick the text for the active language, fall back to the other if empty. */
export function pickBilingual(text: BilingualText | undefined, language: 'ar' | 'en'): string {
  if (!text) return '';
  if (language === 'ar') return text.ar || text.en;
  return text.en || text.ar;
}

/**
 * Pick the text for the active language with NO fallback to the other side.
 * The bilingual side-by-side layout renders the same blocks twice (ar + en);
 * with the falling-back pickBilingual an empty side would mirror the other
 * language, defeating the two-column promise. This returns only the requested
 * side (empty string when that side is blank).
 */
export function pickBilingualStrict(text: BilingualText | undefined, language: 'ar' | 'en'): string {
  return language === 'ar' ? (text?.ar ?? '') : (text?.en ?? '');
}

/**
 * Across an arbitrary object/profile, decide which side is "dominant" by
 * counting non-empty BilingualText sides. Used at download time to detect
 * a mixed-language render (e.g., user toggled to EN but most fields are
 * Arabic-only → would produce a half-Arabic half-English PDF).
 *
 * Returns 'ar' / 'en' if one side has clearly more content (≥1.5×), else
 * 'mixed' for genuinely bilingual profiles.
 */
export function dominantBilingualLang(node: unknown): 'ar' | 'en' | 'mixed' {
  let ar = 0;
  let en = 0;
  const visit = (v: unknown) => {
    if (v == null) return;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return;
    if (Array.isArray(v)) { v.forEach(visit); return; }
    if (typeof v === 'object') {
      const o = v as Record<string, unknown>;
      const looksBilingual = ('ar' in o || 'en' in o) && Object.keys(o).length <= 4;
      if (looksBilingual) {
        if (typeof o.ar === 'string' && o.ar.trim()) ar++;
        if (typeof o.en === 'string' && o.en.trim()) en++;
        return;
      }
      Object.values(o).forEach(visit);
    }
  };
  visit(node);
  if (ar === 0 && en === 0) return 'mixed';
  if (ar >= en * 1.5) return 'ar';
  if (en >= ar * 1.5) return 'en';
  return 'mixed';
}

/** Is a bilingual field empty in both languages? */
export function isBilingualEmpty(text: BilingualText | undefined): boolean {
  if (!text) return true;
  return !text.ar.trim() && !text.en.trim();
}
