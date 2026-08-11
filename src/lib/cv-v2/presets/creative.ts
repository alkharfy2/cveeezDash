/**
 * creative — sidebar-right, creative-purple, modern-sans, spacious.
 *
 * Bold, visually distinctive layout for designers, marketing, content,
 * and creative-industry roles. Sidebar on the visual right keeps the
 * portrait + skills + interests in a single glance. The spacious density
 * gives every section room to breathe — visual hierarchy over density.
 *
 * Best for: designers, copywriters, marketing, content creators,
 * brand managers, product designers.
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  // Full-width header
  { id: 'cr-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },

  // Main column (left, 65%): prose
  { id: 'cr-summary', type: 'summary', order: 1, column: 'main', visible: true, style: {} },
  { id: 'cr-experience', type: 'experience', order: 2, column: 'main', visible: true, style: {} },
  { id: 'cr-projects', type: 'projects', order: 3, column: 'main', visible: true, style: {} },
  { id: 'cr-awards', type: 'awards', order: 4, column: 'main', visible: true, style: {} },
  { id: 'cr-education', type: 'education', order: 5, column: 'main', visible: true, style: {} },

  // Sidebar (right, 35%): visual lists
  { id: 'cr-skills', type: 'skills', order: 0, column: 'sidebar', visible: true, style: {} },
  { id: 'cr-languages', type: 'languages', order: 1, column: 'sidebar', visible: true, style: {} },
  { id: 'cr-certifications', type: 'certifications', order: 2, column: 'sidebar', visible: true, style: {} },
  { id: 'cr-interests', type: 'interests', order: 3, column: 'sidebar', visible: true, style: {} },
  { id: 'cr-portfolio-link', type: 'portfolio-link', order: 4, column: 'sidebar', visible: true, style: {} },
];

export const CREATIVE: Document = {
  id: 'preset-creative',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Creative',
  language: 'en',
  preset: 'creative',
  layout: 'sidebar-right',
  theme: {
    palette: 'creative-purple',
    typography: 'modern-sans',
    density: 'spacious',
  },
  blocks,
  isPublic: false,
  createdAt: '2026-05-12T00:00:00Z',
  updatedAt: '2026-05-12T00:00:00Z',
};
