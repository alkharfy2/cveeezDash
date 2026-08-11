/**
 * trio-corporate — three-column corporate CV.
 *
 * Wide center column for experience/education + narrow left sidebar for
 * skills/languages + narrow right "extras" column for certifications/
 * volunteer. Matches the print idiom of consulting firms' bio sheets:
 * dense, scan-friendly, every section visible above the fold.
 *
 * Best for: consultants, senior managers, anyone with 10+ items across
 * 4+ section types where a single sidebar can't hold the load.
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  { id: 'tc-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },
  // Sidebar (start) — identity + skills
  { id: 'tc-summary', type: 'summary', order: 1, column: 'sidebar', visible: true, style: {} },
  { id: 'tc-skills', type: 'skills', order: 2, column: 'sidebar', visible: true, style: {} },
  { id: 'tc-languages', type: 'languages', order: 3, column: 'sidebar', visible: true, style: {} },
  // Main (center) — experience + education
  { id: 'tc-experience', type: 'experience', order: 4, column: 'main', visible: true, style: {} },
  { id: 'tc-education', type: 'education', order: 5, column: 'main', visible: true, style: {} },
  { id: 'tc-projects', type: 'projects', order: 6, column: 'main', visible: true, style: {} },
  // Extras (end) — credentials + extras
  { id: 'tc-certifications', type: 'certifications', order: 7, column: 'extras', visible: true, style: {} },
  { id: 'tc-awards', type: 'awards', order: 8, column: 'extras', visible: true, style: {} },
  { id: 'tc-volunteer', type: 'volunteer', order: 9, column: 'extras', visible: true, style: {} },
];

export const TRIO_CORPORATE: Document = {
  id: 'preset-trio-corporate',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Trio Corporate',
  language: 'en',
  preset: 'trio-corporate',
  layout: 'three-column',
  theme: {
    palette: 'classic-navy',
    typography: 'modern-sans',
    density: 'compact',
    decorations: {
      sidebarFillColor: '#f1f5f9',
      sectionTitleStyle: 'bar',
    },
  },
  blocks,
  isPublic: false,
  createdAt: '2026-05-22T00:00:00Z',
  updatedAt: '2026-05-22T00:00:00Z',
};
