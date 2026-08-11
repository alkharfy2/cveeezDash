/**
 * split-magazine — three-column editorial layout with strong typography.
 *
 * Narrow left "table of contents" sidebar (skills + languages), wide
 * center for experience, narrow right for credentials/awards. The "soft"
 * vibe lives in the photo-ring decoration and serif typography — feels
 * like an interview spread in a print magazine rather than a corporate
 * deck.
 *
 * Best for: editors, journalists, comms professionals, anyone presenting
 * a personal narrative more than a chronological resume.
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  { id: 'sm-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },
  { id: 'sm-summary', type: 'summary', order: 1, column: 'sidebar', visible: true, style: {} },
  { id: 'sm-skills', type: 'skills', order: 2, column: 'sidebar', visible: true, style: {} },
  { id: 'sm-languages', type: 'languages', order: 3, column: 'sidebar', visible: true, style: {} },
  { id: 'sm-interests', type: 'interests', order: 4, column: 'sidebar', visible: true, style: {} },
  { id: 'sm-experience', type: 'experience', order: 5, column: 'main', visible: true, style: {} },
  { id: 'sm-publications', type: 'publications', order: 6, column: 'main', visible: true, style: {} },
  { id: 'sm-education', type: 'education', order: 7, column: 'extras', visible: true, style: {} },
  { id: 'sm-awards', type: 'awards', order: 8, column: 'extras', visible: true, style: {} },
  { id: 'sm-certifications', type: 'certifications', order: 9, column: 'extras', visible: true, style: {} },
];

export const SPLIT_MAGAZINE: Document = {
  id: 'preset-split-magazine',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Split Magazine',
  language: 'en',
  preset: 'split-magazine',
  layout: 'three-column',
  theme: {
    palette: 'warm-burgundy',
    typography: 'classic-serif',
    density: 'comfortable',
    decorations: {
      photoShape: 'circle',
      photoRingWidth: 3,
      sectionTitleStyle: 'dot-line',
      nameStyle: 'block-accent',
    },
  },
  blocks,
  isPublic: false,
  createdAt: '2026-05-22T00:00:00Z',
  updatedAt: '2026-05-22T00:00:00Z',
};
