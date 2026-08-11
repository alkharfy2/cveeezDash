/**
 * Density presets — control overall whitespace and font scale.
 *
 * 3 presets cover 90%+ of real CV use cases:
 *   compact      — fit more content (ATS-friendly, 1-page resumes)
 *   comfortable  — default, balanced reading
 *   spacious     — premium feel, exec/c-suite documents
 *
 * Values are in PDF points (1pt ≈ 1.33px). A4 is 595 × 842 points.
 *
 * DensityId is defined in schema/document.ts (single source of truth).
 */

import type { DensityId } from '../schema/document';

export interface SpacingScale {
  pageMarginTop: number;
  pageMarginBottom: number;
  pageMarginX: number;
  sectionGap: number;        // between sections (Experience → Education)
  itemGap: number;           // between items in a section (job → next job)
  paragraphGap: number;      // between paragraphs in an item
  bulletGap: number;         // between bullets in a list
  fontSize: {
    h1: number;
    h2: number;
    h3: number;
    body: number;
    small: number;
  };
  lineHeight: {
    heading: number;
    body: number;
  };
}

export const DENSITY_PRESETS = {
  compact: {
    pageMarginTop: 24,
    pageMarginBottom: 24,
    pageMarginX: 32,
    sectionGap: 10,
    itemGap: 6,
    paragraphGap: 3,
    bulletGap: 2,
    fontSize: { h1: 20, h2: 12, h3: 10, body: 9, small: 8 },
    lineHeight: { heading: 1.2, body: 1.35 },
  },
  comfortable: {
    pageMarginTop: 36,
    pageMarginBottom: 36,
    pageMarginX: 40,
    sectionGap: 14,
    itemGap: 10,
    paragraphGap: 5,
    bulletGap: 3,
    fontSize: { h1: 24, h2: 14, h3: 11, body: 10, small: 9 },
    lineHeight: { heading: 1.25, body: 1.5 },
  },
  spacious: {
    pageMarginTop: 48,
    pageMarginBottom: 48,
    pageMarginX: 48,
    sectionGap: 20,
    itemGap: 14,
    paragraphGap: 7,
    bulletGap: 4,
    fontSize: { h1: 28, h2: 16, h3: 12, body: 11, small: 10 },
    lineHeight: { heading: 1.3, body: 1.6 },
  },
} as const satisfies Record<DensityId, SpacingScale>;

export const DENSITY_IDS = Object.keys(DENSITY_PRESETS) as DensityId[];

// ── Page geometry (A3/A4) ────────────────────────────────────────────────
/** 1mm in PDF points (72pt / 25.4mm). */
export const MM_TO_PT = 72 / 25.4;

/** Physical page dimensions in mm, keyed by page size. A4 is the default;
 *  Letter (US/Canada) is 215.9 × 279.4mm. Consumed by the Page primitive
 *  (width/min-height), the preview page-guide math, and the print @page rule. */
export const PAGE_DIMENSIONS = {
  a4: { widthMm: 210, heightMm: 297, cssSize: 'A4' },
  letter: { widthMm: 215.9, heightMm: 279.4, cssSize: 'letter' },
} as const;

export type PageSizeKey = keyof typeof PAGE_DIMENSIONS;

/** Uniform page-margin presets in mm (narrow/normal/wide). `normal` (14mm)
 *  matches the historical print @page margin. */
export const PAGE_MARGIN_MM: Record<'narrow' | 'normal' | 'wide', number> = {
  narrow: 10,
  normal: 14,
  wide: 20,
};
