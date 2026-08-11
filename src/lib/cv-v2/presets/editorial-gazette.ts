/**
 * editorial-gazette — three-column serif spread with a newspaper feel.
 *
 * Narrow left column for the "masthead" (summary + skills + languages), a
 * wide center for experience + projects, a narrow right for credentials.
 * Serif typography, dot-line section titles, and DASH bullets (the newly
 * surfaced decoration) give it a print-editorial character distinct from
 * split-magazine (which is warm-burgundy with circular photo).
 *
 * Best for: editors, journalists, communications and content professionals
 * presenting a narrative more than a chronology.
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  { id: 'eg-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },
  { id: 'eg-summary', type: 'summary', order: 1, column: 'sidebar', visible: true, style: {} },
  { id: 'eg-skills', type: 'skills', order: 2, column: 'sidebar', visible: true, style: {} },
  { id: 'eg-languages', type: 'languages', order: 3, column: 'sidebar', visible: true, style: {} },
  { id: 'eg-experience', type: 'experience', order: 4, column: 'main', visible: true, style: {} },
  { id: 'eg-projects', type: 'projects', order: 5, column: 'main', visible: true, style: {} },
  { id: 'eg-education', type: 'education', order: 6, column: 'extras', visible: true, style: {} },
  { id: 'eg-certifications', type: 'certifications', order: 7, column: 'extras', visible: true, style: {} },
  { id: 'eg-awards', type: 'awards', order: 8, column: 'extras', visible: true, style: {} },
];

export const EDITORIAL_GAZETTE: Document = {
  id: 'preset-editorial-gazette',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Editorial Gazette',
  language: 'en',
  preset: 'editorial-gazette',
  layout: 'three-column',
  theme: {
    palette: 'formal-gray',
    typography: 'classic-serif',
    density: 'compact',
    decorations: {
      sectionTitleStyle: 'dot-line',
      photoShape: 'square',
      photoRingWidth: 0,
      bulletShape: 'dash',
      nameStyle: 'block-accent',
    },
  },
  blocks,
  isPublic: false,
  createdAt: '2026-07-04T00:00:00Z',
  updatedAt: '2026-07-04T00:00:00Z',
};
