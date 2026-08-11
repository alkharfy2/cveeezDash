/**
 * minimal-pro — single-column, formal-gray, classic-serif, compact.
 *
 * Ultra-minimal, ATS-bulletproof. Maximum content per page. No
 * decorations, no color blocks, no two-column tricks that confuse some
 * ATSes. The page reads like a journal article: name, role, then
 * sequential sections in classic-serif.
 *
 * Best for: senior executives, lawyers, academics, anywhere conservatism
 * + density beats visual polish.
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  { id: 'mp-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },
  { id: 'mp-summary', type: 'summary', order: 1, column: 'main', visible: true, style: {} },
  { id: 'mp-experience', type: 'experience', order: 2, column: 'main', visible: true, style: {} },
  { id: 'mp-education', type: 'education', order: 3, column: 'main', visible: true, style: {} },
  { id: 'mp-skills', type: 'skills', order: 4, column: 'main', visible: true, style: {} },
  { id: 'mp-certifications', type: 'certifications', order: 5, column: 'main', visible: true, style: {} },
  { id: 'mp-languages', type: 'languages', order: 6, column: 'main', visible: true, style: {} },
  { id: 'mp-awards', type: 'awards', order: 7, column: 'main', visible: true, style: {} },
  { id: 'mp-references', type: 'references', order: 8, column: 'main', visible: true, style: {} },
];

export const MINIMAL_PRO: Document = {
  id: 'preset-minimal-pro',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Minimal Professional',
  language: 'en',
  preset: 'minimal-pro',
  layout: 'single-column',
  theme: {
    palette: 'formal-gray',
    typography: 'classic-serif',
    density: 'compact',
  },
  blocks,
  isPublic: false,
  createdAt: '2026-05-12T00:00:00Z',
  updatedAt: '2026-05-12T00:00:00Z',
};
