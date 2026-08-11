/**
 * Typography presets for cveeez 2.0 templates.
 *
 * Each preset defines the font-family used by the render pipeline. The preview
 * DOM and the printed PDF share ONE pipeline (HTML primitives + headless
 * Chromium), both loading the same /public/fonts/cv-v2 TTFs via @font-face
 * (src/lib/cv-v2/render/fonts.ts) — so a single `pdf` stack per slot is the
 * whole story. The legacy separate `web` CSS stacks were dead code (consumed
 * nowhere since the react-pdf renderer was retired) and have been removed.
 *
 * RULE: the FIRST family in each `pdf` value MUST be @font-face-registered in
 * render/fonts.ts — serverless Chromium has NO system fonts, so any family
 * that isn't shipped as a TTF simply doesn't exist in the printed PDF. Later
 * entries are best-effort fallbacks for local browsers only.
 *
 * TypographyId is defined in schema/document.ts (single source of truth).
 */

import type { TypographyId } from '../schema/document';

export interface FontStack {
  /** CSS font-family stack — used verbatim by preview AND print (see above). */
  pdf: string;
}

export interface FontStackPair {
  heading: FontStack;
  body: FontStack;
}

export interface TypographyStack {
  ar: FontStackPair;
  en: FontStackPair;
}

export const TYPOGRAPHY_PRESETS = {
  'modern-sans': {
    ar: {
      heading: { pdf: 'Cairo' },
      body: { pdf: 'Cairo' },
    },
    en: {
      heading: { pdf: 'Poppins' },
      body: { pdf: 'Lato' },
    },
  },
  'classic-serif': {
    // Amiri is finally live (F8). The old Cairo fallback worked around a
    // react-pdf bidi crash ("Cannot read properties of undefined (reading
    // 'id')" in reorderLine) that no longer applies — the renderer is now the
    // browser/Chromium text engine, which shapes Amiri correctly. The TTFs
    // were already @font-face-registered; this preset just never pointed at
    // them.
    ar: {
      heading: { pdf: 'Amiri' },
      body: { pdf: 'Amiri' },
    },
    en: {
      // Amiri ships Latin serif glyphs (Crimson-derived), so the SHIPPED TTF
      // guarantees a serif Latin on serverless Chromium too; Georgia/Times are
      // richer local-browser fallbacks that never apply in the print pipeline.
      heading: { pdf: "'Amiri', Georgia, 'Times New Roman', serif" },
      body: { pdf: "'Amiri', Georgia, 'Times New Roman', serif" },
    },
  },
  'tech-mono': {
    ar: {
      heading: { pdf: 'Cairo' },
      body: { pdf: 'Cairo' },
    },
    en: {
      heading: { pdf: 'Poppins' },
      // A real shipped mono at last (F8) — JetBrainsMono-*.ttf is registered
      // in render/fonts.ts; previously this fell back to Lato so the
      // "tech-mono" preset printed proportional type.
      body: { pdf: "'JetBrains Mono', Consolas, monospace" },
    },
  },
  'arabic-traditional': {
    ar: {
      heading: { pdf: 'Tajawal' },
      body: { pdf: 'Tajawal' },
    },
    en: {
      heading: { pdf: 'Lato' },
      body: { pdf: 'Lato' },
    },
  },
} as const satisfies Record<TypographyId, TypographyStack>;

export const TYPOGRAPHY_IDS = Object.keys(TYPOGRAPHY_PRESETS) as TypographyId[];

export const DEFAULT_TYPOGRAPHY: TypographyId = 'modern-sans';
