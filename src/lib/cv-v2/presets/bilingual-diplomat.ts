/**
 * bilingual-diplomat — Arabic + English side-by-side on a single page.
 *
 * The first preset to showcase the `bilingual-side-by-side` layout: every
 * section renders twice (AR column + EN column) with strict per-side language
 * picking, so a recruiter scans both languages at once. Restrained, formal
 * serif treatment — underline titles, no header band (the bilingual branch
 * draws none), inline name.
 *
 * Best for: GCC government roles, international organizations / NGOs, and
 * anyone required to submit one document in both languages.
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  { id: 'bd-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },
  { id: 'bd-summary', type: 'summary', order: 1, column: 'main', visible: true, style: {} },
  { id: 'bd-experience', type: 'experience', order: 2, column: 'main', visible: true, style: {} },
  { id: 'bd-education', type: 'education', order: 3, column: 'main', visible: true, style: {} },
  { id: 'bd-skills', type: 'skills', order: 4, column: 'main', visible: true, style: {} },
  { id: 'bd-languages', type: 'languages', order: 5, column: 'main', visible: true, style: {} },
  { id: 'bd-certifications', type: 'certifications', order: 6, column: 'main', visible: true, style: {} },
];

export const BILINGUAL_DIPLOMAT: Document = {
  id: 'preset-bilingual-diplomat',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Bilingual Diplomat',
  language: 'bilingual',
  preset: 'bilingual-diplomat',
  layout: 'bilingual-side-by-side',
  theme: {
    palette: 'classic-navy',
    typography: 'classic-serif',
    density: 'comfortable',
    decorations: {
      sectionTitleStyle: 'underline',
      photoShape: 'circle',
      photoRingWidth: 2,
      nameStyle: 'inline',
    },
  },
  blocks,
  isPublic: false,
  createdAt: '2026-07-04T00:00:00Z',
  updatedAt: '2026-07-04T00:00:00Z',
};
