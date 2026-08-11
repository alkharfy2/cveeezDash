/**
 * academic — Academic/research CV preset.
 *
 * The "faculty position / research grant" preset. Spacious density +
 * formal-gray palette + classic-serif typography. Education sits prominently
 * (academic credentials matter most), followed by Experience (research
 * positions), Projects (research projects), Awards (grants/recognition),
 * Certifications (specialized training), and References (committee members).
 *
 * Best for: university teaching positions, research grant applications,
 * PhD/postdoc submissions, scientific conference talks.
 *
 * Note: a dedicated "publications" block is planned for Phase 4 (currently
 * users would use the Projects block as a proxy or add publications via the
 * custom-text block).
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  { id: 'ac-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },
  { id: 'ac-summary', type: 'summary', order: 1, column: 'main', visible: true, style: {} },
  { id: 'ac-education', type: 'education', order: 2, column: 'main', visible: true, style: {} },
  { id: 'ac-experience', type: 'experience', order: 3, column: 'main', visible: true, style: {} },
  { id: 'ac-projects', type: 'projects', order: 4, column: 'main', visible: true, style: {} },
  { id: 'ac-awards', type: 'awards', order: 5, column: 'main', visible: true, style: {} },
  { id: 'ac-certifications', type: 'certifications', order: 6, column: 'main', visible: true, style: {} },
  { id: 'ac-languages', type: 'languages', order: 7, column: 'main', visible: true, style: {} },
  { id: 'ac-references', type: 'references', order: 8, column: 'main', visible: true, style: {} },
];

export const ACADEMIC: Document = {
  id: 'preset-academic',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Academic',
  language: 'en',
  preset: 'academic',
  layout: 'single-column',
  theme: {
    palette: 'formal-gray',
    typography: 'classic-serif',
    density: 'spacious',
  },
  blocks,
  isPublic: false,
  createdAt: '2026-05-12T00:00:00Z',
  updatedAt: '2026-05-12T00:00:00Z',
};
