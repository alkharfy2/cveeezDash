/**
 * Color palettes for cveeez 2.0 templates.
 *
 * Curated palette set (not 1000 random colors): each palette is paired with a specific
 * personality. Adding a 9th palette requires answering "what document personality does it serve?"
 *
 * PaletteId itself is defined in schema/document.ts (Zod-derived, single source of truth).
 * Adding a palette: add to PaletteIdSchema in schema, then add the matching key here.
 */

import type { PaletteId } from '../schema/document';

export interface ColorPalette {
  primary: string;      // brand color, used for headings + section titles
  secondary: string;    // muted variant of primary for sub-text
  accent: string;       // contrasting highlight for links, dates, metrics
  text: string;         // body text — must pass WCAG AA against background
  textMuted: string;    // labels, dates, secondary info
  background: string;   // page background
  surface: string;      // card backgrounds, sidebar fills
  border: string;       // dividers, borders
}

export const COLOR_PALETTES = {
  'classic-navy': {
    primary: '#1e3a5f',
    secondary: '#4a6fa5',
    accent: '#2196f3',
    text: '#1a202c',
    textMuted: '#64748b',
    background: '#ffffff',
    surface: '#f8fafc',
    border: '#e2e8f0',
  },
  'modern-teal': {
    primary: '#0f766e',
    secondary: '#0d9488',
    accent: '#14b8a6',
    text: '#1a202c',
    textMuted: '#64748b',
    background: '#ffffff',
    surface: '#f0fdfa',
    border: '#ccfbf1',
  },
  'executive-black': {
    // Note: primary and text are intentionally slightly different (#0d0d0d vs
    // #1a1a1a). Earlier they were identical, which caused react-pdf to blank
    // entire Arabic documents — the renderer's bidi shaping appears to collapse
    // adjacent text runs of identical color, and that collapse crashes when the
    // collapsed run spans Arabic codepoints. Keeping them distinct prevents the
    // optimisation from kicking in. Visually indistinguishable.
    primary: '#0d0d0d',
    secondary: '#404040',
    accent: '#c9a227',
    text: '#1a1a1a',
    textMuted: '#525252',
    background: '#ffffff',
    surface: '#fafafa',
    border: '#e5e5e5',
  },
  'warm-burgundy': {
    primary: '#7c2d12',
    secondary: '#9a3412',
    accent: '#ea580c',
    text: '#1a202c',
    textMuted: '#78716c',
    background: '#fffbf7',
    surface: '#fef7f0',
    border: '#fed7aa',
  },
  'creative-purple': {
    primary: '#581c87',
    secondary: '#7c3aed',
    accent: '#a855f7',
    text: '#1a202c',
    textMuted: '#64748b',
    background: '#ffffff',
    surface: '#faf5ff',
    border: '#e9d5ff',
  },
  'tech-green': {
    primary: '#14532d',
    secondary: '#15803d',
    accent: '#22c55e',
    text: '#1a202c',
    textMuted: '#64748b',
    background: '#ffffff',
    surface: '#f0fdf4',
    border: '#bbf7d0',
  },
  'formal-gray': {
    primary: '#374151',
    secondary: '#6b7280',
    accent: '#3b82f6',
    text: '#111827',
    textMuted: '#6b7280',
    background: '#ffffff',
    surface: '#f9fafb',
    border: '#e5e7eb',
  },
  'saudi-green': {
    // Saudi flag green + traditional gold accent — for formal Saudi/GCC documents.
    primary: '#006c35',
    secondary: '#1e7a4d',
    accent: '#bf9b30',
    text: '#1a202c',
    textMuted: '#525252',
    background: '#ffffff',
    surface: '#f0fdf4',
    border: '#d1fae5',
  },
} as const satisfies Record<PaletteId, ColorPalette>;

export const PALETTE_IDS = Object.keys(COLOR_PALETTES) as PaletteId[];

export const DEFAULT_PALETTE: PaletteId = 'classic-navy';
