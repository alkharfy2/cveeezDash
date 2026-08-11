/**
 * night-onyx — dark-canvas executive résumé with gold accents.
 *
 * A single-column layout painted on a near-black page (customColors override
 * the whole palette: dark background/surface, light body text, gold primary/
 * accent). Square gold bullets, a gold photo ring, dot-line titles, and a
 * large block-accent name. Stands out sharply among the otherwise-light
 * catalog.
 *
 * Best for: senior executives, personal-brand-forward candidates, and
 * hospitality / luxury-sector profiles. NOTE: verify the dark page background
 * bleeds edge-to-edge across every page on PDF export (Chromium print) before
 * relying on it for multi-page CVs.
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  { id: 'no-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },
  { id: 'no-summary', type: 'summary', order: 1, column: 'main', visible: true, style: {} },
  { id: 'no-experience', type: 'experience', order: 2, column: 'main', visible: true, style: {} },
  { id: 'no-skills', type: 'skills', order: 3, column: 'main', visible: true, style: {} },
  { id: 'no-projects', type: 'projects', order: 4, column: 'main', visible: true, style: {} },
  { id: 'no-education', type: 'education', order: 5, column: 'main', visible: true, style: {} },
  { id: 'no-awards', type: 'awards', order: 6, column: 'main', visible: true, style: {} },
];

export const NIGHT_ONYX: Document = {
  id: 'preset-night-onyx',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Night Onyx',
  language: 'en',
  preset: 'night-onyx',
  layout: 'single-column',
  theme: {
    palette: 'executive-black',
    typography: 'modern-sans',
    density: 'comfortable',
    // Repaint the whole palette dark. Light text + gold accents on a near-black
    // page. resolveTheme spreads these over the base palette.
    customColors: {
      background: '#0f1115',
      surface: '#1a1d24',
      text: '#e6e8ec',
      textMuted: '#9aa1ac',
      primary: '#f0d68a',
      secondary: '#e6e8ec',
      accent: '#d4af37',
      border: '#2b2f3a',
    },
    decorations: {
      sectionTitleStyle: 'dot-line',
      sectionTitleBgColor: '#d4af37',
      photoShape: 'circle',
      photoRingColor: '#d4af37',
      photoRingWidth: 2,
      bulletShape: 'square',
      bulletColor: '#d4af37',
      nameStyle: 'block-accent',
    },
  },
  blocks,
  isPublic: false,
  createdAt: '2026-07-04T00:00:00Z',
  updatedAt: '2026-07-04T00:00:00Z',
};
