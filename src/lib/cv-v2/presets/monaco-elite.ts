/**
 * monaco-elite — elegant 2×2 grid with a black-and-gold palette.
 *
 * The "elegant" vibe paired with the grid-4 layout: each section becomes
 * an outlined card, the header carries a refined block-accent name, and
 * the palette leans Executive Black for the typography. Designed to feel
 * like a luxury brand's media kit rather than a corporate CV.
 *
 * Best for: senior creatives, brand strategists, hospitality / luxury
 * sector candidates, anyone whose CV is itself a personal brand asset.
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  { id: 'me-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },
  { id: 'me-summary', type: 'summary', order: 1, column: 'full', visible: true, style: { marginBottom: 12 } },
  { id: 'me-experience', type: 'experience', order: 2, column: 'main', visible: true, style: {} },
  { id: 'me-projects', type: 'projects', order: 3, column: 'main', visible: true, style: {} },
  { id: 'me-skills', type: 'skills', order: 4, column: 'main', visible: true, style: {} },
  { id: 'me-awards', type: 'awards', order: 5, column: 'main', visible: true, style: {} },
];

export const MONACO_ELITE: Document = {
  id: 'preset-monaco-elite',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Monaco Elite',
  language: 'en',
  preset: 'monaco-elite',
  layout: 'grid-4',
  theme: {
    palette: 'executive-black',
    typography: 'classic-serif',
    density: 'comfortable',
    decorations: {
      headerShape: 'flat',
      photoShape: 'circle',
      photoRingWidth: 2,
      photoRingColor: '#d4af37',
      nameStyle: 'block-accent',
      sectionTitleStyle: 'plain',
    },
  },
  blocks,
  isPublic: false,
  createdAt: '2026-05-22T00:00:00Z',
  updatedAt: '2026-05-22T00:00:00Z',
};
