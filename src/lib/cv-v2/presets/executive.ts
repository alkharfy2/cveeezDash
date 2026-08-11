/**
 * executive — single-column, executive-black, classic-serif, spacious density.
 *
 * The senior-leadership CV. Serif typography signals gravitas; spacious density
 * communicates "I have nothing to prove by cramming the page". The Strengths
 * block sits prominently right after the summary — its "Top strengths backed by
 * metrics" is the executive elevator pitch.
 *
 * Best for: VP+, C-suite, board-track candidates, executive search submissions.
 */

import type { Document, Block } from '../schema';

// Strengths block sits prominently after Summary in English (Phase 3 strength
// section); in Arabic, the dispatcher skips it for now (react-pdf bidi bug).
// When the upstream fix lands, the block reappears automatically in Arabic.
const blocks: Block[] = [
  { id: 'ex-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },
  { id: 'ex-summary', type: 'summary', order: 1, column: 'main', visible: true, style: {} },
  { id: 'ex-strengths', type: 'strengths', order: 2, column: 'main', visible: true, style: {} },
  { id: 'ex-experience', type: 'experience', order: 3, column: 'main', visible: true, style: {} },
  { id: 'ex-education', type: 'education', order: 4, column: 'main', visible: true, style: {} },
  { id: 'ex-awards', type: 'awards', order: 5, column: 'main', visible: true, style: {} },
  { id: 'ex-certifications', type: 'certifications', order: 6, column: 'main', visible: true, style: {} },
  { id: 'ex-languages', type: 'languages', order: 7, column: 'main', visible: true, style: {} },
];

export const EXECUTIVE: Document = {
  id: 'preset-executive',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Executive',
  language: 'en',
  preset: 'executive',
  layout: 'single-column',
  theme: {
    palette: 'executive-black',
    typography: 'classic-serif',
    density: 'spacious',
  },
  blocks,
  isPublic: false,
  createdAt: '2026-05-12T00:00:00Z',
  updatedAt: '2026-05-12T00:00:00Z',
};
