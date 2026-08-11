/**
 * eu-format — sidebar-left, classic-navy, modern-sans, comfortable.
 *
 * European-style CV (loosely modeled on the Europass layout). Photo +
 * contact + personal info in the visual-left sidebar, prose in the main
 * column. Heavier on "personal details" than the US-style CV — useful in
 * Germany, France, Italy, Spain, plus the Gulf where personal info
 * (DOB, nationality, marital status) is commonly expected.
 *
 * Best for: candidates applying in continental Europe or the Gulf with
 * an employer that asks for "European-format" or "full personal details".
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  // Full-width header (name + title at the top)
  { id: 'eu-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },

  // Sidebar (left, 35%): personal + scannable lists
  { id: 'eu-gcc', type: 'gcc-info', order: 0, column: 'sidebar', visible: true, style: {} },
  { id: 'eu-languages', type: 'languages', order: 1, column: 'sidebar', visible: true, style: {} },
  { id: 'eu-skills', type: 'skills', order: 2, column: 'sidebar', visible: true, style: {} },
  { id: 'eu-certifications', type: 'certifications', order: 3, column: 'sidebar', visible: true, style: {} },
  { id: 'eu-interests', type: 'interests', order: 4, column: 'sidebar', visible: true, style: {} },

  // Main column (right, 65%): prose
  { id: 'eu-summary', type: 'summary', order: 1, column: 'main', visible: true, style: {} },
  { id: 'eu-experience', type: 'experience', order: 2, column: 'main', visible: true, style: {} },
  { id: 'eu-education', type: 'education', order: 3, column: 'main', visible: true, style: {} },
  { id: 'eu-projects', type: 'projects', order: 4, column: 'main', visible: true, style: {} },
  { id: 'eu-awards', type: 'awards', order: 5, column: 'main', visible: true, style: {} },
  { id: 'eu-volunteer', type: 'volunteer', order: 6, column: 'main', visible: true, style: {} },
];

export const EU_FORMAT: Document = {
  id: 'preset-eu-format',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'European Format',
  language: 'en',
  preset: 'eu-format',
  layout: 'sidebar-left',
  theme: {
    palette: 'classic-navy',
    typography: 'modern-sans',
    density: 'comfortable',
  },
  blocks,
  isPublic: false,
  createdAt: '2026-05-12T00:00:00Z',
  updatedAt: '2026-05-12T00:00:00Z',
};
