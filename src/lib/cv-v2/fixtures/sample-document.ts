/**
 * Sample Document for the playground — orders the blocks for a generic single-column
 * CV layout that exercises every implemented block type at least once.
 *
 * Phase 3 will replace this with curated presets (classic-professional, executive,
 * saudi-formal, etc.) — Phase 1's sample just proves the dispatcher + renderer work
 * end-to-end against real bilingual data.
 */

import type { Document, Block } from '../schema';

const ALL_BLOCKS: Block[] = [
  { id: 'b1', type: 'header', order: 0, column: 'main', visible: true, style: {} },
  { id: 'b2', type: 'summary', order: 1, column: 'main', visible: true, style: {} },
  { id: 'b3', type: 'experience', order: 2, column: 'main', visible: true, style: {} },
  { id: 'b4', type: 'education', order: 3, column: 'main', visible: true, style: {} },
  { id: 'b5', type: 'strengths', order: 4, column: 'main', visible: true, style: {} },
  { id: 'b6', type: 'skills', order: 5, column: 'main', visible: true, style: {} },
  { id: 'b7', type: 'languages', order: 6, column: 'main', visible: true, style: {} },
  { id: 'b8', type: 'certifications', order: 7, column: 'main', visible: true, style: {} },
  { id: 'b9', type: 'projects', order: 8, column: 'main', visible: true, style: {} },
  { id: 'b10', type: 'awards', order: 9, column: 'main', visible: true, style: {} },
  { id: 'b11', type: 'volunteer', order: 10, column: 'main', visible: true, style: {} },
  { id: 'b12', type: 'gcc-info', order: 11, column: 'main', visible: true, style: {} },
  { id: 'b13', type: 'portfolio-link', order: 12, column: 'main', visible: true, style: {} },
  { id: 'b14', type: 'interests', order: 13, column: 'main', visible: true, style: {} },
];

export const SAMPLE_DOCUMENT: Document = {
  id: 'sample-doc-001',
  userId: 'sample-user',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Sample CV',
  language: 'en',  // overridden by the playground UI
  preset: 'classic-professional',
  layout: 'single-column',
  theme: {
    palette: 'classic-navy',
    typography: 'modern-sans',
    density: 'comfortable',
  },
  blocks: ALL_BLOCKS,
  isPublic: false,
  createdAt: '2026-05-12T00:00:00Z',
  updatedAt: '2026-05-12T00:00:00Z',
};
