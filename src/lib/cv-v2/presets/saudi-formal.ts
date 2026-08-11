/**
 * saudi-formal — Saudi/Gulf formal CV.
 *
 * The "Aramco interview" preset. Saudi-green primary, traditional gold accent.
 * GCC personal info block sits high in the document — Saudi/Gulf employers
 * expect it visible upfront (nationality, visa status, Hijri DOB, marital
 * status). Classic-serif typography signals gravitas; comfortable density
 * keeps the page formal but readable.
 *
 * Best for: Saudi government applications, Gulf-state company applications,
 * traditional industries (banking, oil & gas, ministries), formal
 * partnerships requiring documented personal status.
 *
 * Differentiator: cveeez is the only Arabic CV builder that ships a GCC-info
 * block as a first-class section (others bury it under "additional
 * information" or omit entirely). This preset surfaces it prominently.
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  { id: 'sf-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },
  { id: 'sf-gcc', type: 'gcc-info', order: 1, column: 'main', visible: true, style: {} },
  { id: 'sf-summary', type: 'summary', order: 2, column: 'main', visible: true, style: {} },
  { id: 'sf-experience', type: 'experience', order: 3, column: 'main', visible: true, style: {} },
  { id: 'sf-education', type: 'education', order: 4, column: 'main', visible: true, style: {} },
  { id: 'sf-skills', type: 'skills', order: 5, column: 'main', visible: true, style: {} },
  { id: 'sf-languages', type: 'languages', order: 6, column: 'main', visible: true, style: {} },
  { id: 'sf-certifications', type: 'certifications', order: 7, column: 'main', visible: true, style: {} },
  { id: 'sf-awards', type: 'awards', order: 8, column: 'main', visible: true, style: {} },
  { id: 'sf-references', type: 'references', order: 9, column: 'main', visible: true, style: {} },
];

export const SAUDI_FORMAL: Document = {
  id: 'preset-saudi-formal',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Saudi Formal',
  language: 'ar',
  preset: 'saudi-formal',
  layout: 'single-column',
  theme: {
    palette: 'saudi-green',
    typography: 'classic-serif',
    density: 'comfortable',
  },
  blocks,
  isPublic: false,
  createdAt: '2026-05-12T00:00:00Z',
  updatedAt: '2026-05-12T00:00:00Z',
};
