/**
 * executive-bars — full-width black bars on every section title.
 *
 * Reference: the "Mohamed Mohsen" / "data entry employee" template
 * (image, row 2 column 5). Each section title sits inside a wide black
 * band with white text — extremely scannable, very corporate. Pairs
 * with a circular photo in the header and a single-column layout.
 *
 * Demonstrates: sectionTitleStyle='full-bar', no sidebar, executive
 * black palette.
 *
 * Best for: senior managers, executives, government roles, anywhere
 * formal contrast reads better than visual flourishes.
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  { id: 'eb-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },
  { id: 'eb-summary', type: 'summary', order: 1, column: 'main', visible: true, style: {} },
  { id: 'eb-experience', type: 'experience', order: 2, column: 'main', visible: true, style: {} },
  { id: 'eb-education', type: 'education', order: 3, column: 'main', visible: true, style: {} },
  { id: 'eb-skills', type: 'skills', order: 4, column: 'main', visible: true, style: {} },
  { id: 'eb-languages', type: 'languages', order: 5, column: 'main', visible: true, style: {} },
];

export const EXECUTIVE_BARS: Document = {
  id: 'preset-executive-bars',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Executive Bars',
  language: 'en',
  preset: 'executive-bars',
  layout: 'single-column',
  theme: {
    palette: 'executive-black',
    typography: 'classic-serif',
    density: 'comfortable',
    decorations: {
      photoShape: 'circle',
      photoRingWidth: 0,
      sectionTitleStyle: 'full-bar',
      sectionTitleBgColor: '#0d0d0d',
      bulletShape: 'square',
      bulletColor: '#0d0d0d',
      nameStyle: 'inline',
    },
  },
  blocks,
  isPublic: false,
  createdAt: '2026-05-21T00:00:00Z',
  updatedAt: '2026-05-21T00:00:00Z',
};
