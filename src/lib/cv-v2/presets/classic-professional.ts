/**
 * classic-professional — single-column, navy/classic-sans, comfortable density.
 *
 * The default starter. Closest analog to Resume.io's "Stockholm" / "London":
 * everything stacks vertically, ample whitespace, easy to read, ATS-friendly.
 *
 * Best for: general-purpose CVs, mid-career professionals, conservative industries
 * (finance, government, legal).
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  { id: 'cp-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },
  { id: 'cp-summary', type: 'summary', order: 1, column: 'main', visible: true, style: {} },
  { id: 'cp-experience', type: 'experience', order: 2, column: 'main', visible: true, style: {} },
  { id: 'cp-education', type: 'education', order: 3, column: 'main', visible: true, style: {} },
  { id: 'cp-skills', type: 'skills', order: 4, column: 'main', visible: true, style: {} },
  { id: 'cp-languages', type: 'languages', order: 5, column: 'main', visible: true, style: {} },
  { id: 'cp-certifications', type: 'certifications', order: 6, column: 'main', visible: true, style: {} },
  { id: 'cp-projects', type: 'projects', order: 7, column: 'main', visible: true, style: {} },
  { id: 'cp-awards', type: 'awards', order: 8, column: 'main', visible: true, style: {} },
  { id: 'cp-volunteer', type: 'volunteer', order: 9, column: 'main', visible: true, style: {} },
  { id: 'cp-interests', type: 'interests', order: 10, column: 'main', visible: true, style: {} },
];

export const CLASSIC_PROFESSIONAL: Document = {
  id: 'preset-classic-professional',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Classic Professional',
  language: 'en',
  preset: 'classic-professional',
  layout: 'single-column',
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
