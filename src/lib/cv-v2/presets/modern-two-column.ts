/**
 * modern-two-column — sidebar-left, modern-teal, modern-sans, comfortable.
 *
 * The "scannable" CV. Recruiters can absorb the sidebar (skills, languages,
 * certifications, GCC info) at a glance while reading prose in the main column
 * (experience, education, summary).
 *
 * Best for: tech/digital roles, agency portfolios, anywhere a recruiter
 * scans dozens of CVs per day.
 *
 * Note on column routing in RTL: the sidebar appears on visual right in Arabic
 * documents (because directedStyle flips the row flex direction). This matches
 * Arabic reader expectations — eye starts at top-right.
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  // Full-width header (spans the whole page above the columns)
  { id: 'mtc-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },

  // Main column (65%): the prose — long-form content
  { id: 'mtc-summary', type: 'summary', order: 1, column: 'main', visible: true, style: {} },
  { id: 'mtc-experience', type: 'experience', order: 2, column: 'main', visible: true, style: {} },
  { id: 'mtc-education', type: 'education', order: 3, column: 'main', visible: true, style: {} },
  { id: 'mtc-projects', type: 'projects', order: 4, column: 'main', visible: true, style: {} },
  { id: 'mtc-awards', type: 'awards', order: 5, column: 'main', visible: true, style: {} },
  { id: 'mtc-volunteer', type: 'volunteer', order: 6, column: 'main', visible: true, style: {} },

  // Sidebar (35%): the scannable lists
  { id: 'mtc-skills', type: 'skills', order: 0, column: 'sidebar', visible: true, style: {} },
  { id: 'mtc-languages', type: 'languages', order: 1, column: 'sidebar', visible: true, style: {} },
  { id: 'mtc-certifications', type: 'certifications', order: 2, column: 'sidebar', visible: true, style: {} },
  { id: 'mtc-gcc', type: 'gcc-info', order: 3, column: 'sidebar', visible: true, style: {} },
  { id: 'mtc-interests', type: 'interests', order: 4, column: 'sidebar', visible: true, style: {} },
];

export const MODERN_TWO_COLUMN: Document = {
  id: 'preset-modern-two-column',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Modern Two-Column',
  language: 'en',
  preset: 'modern-two-column',
  layout: 'sidebar-left',
  theme: {
    palette: 'modern-teal',
    typography: 'modern-sans',
    density: 'comfortable',
  },
  blocks,
  isPublic: false,
  createdAt: '2026-05-12T00:00:00Z',
  updatedAt: '2026-05-12T00:00:00Z',
};
