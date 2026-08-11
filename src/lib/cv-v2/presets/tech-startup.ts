/**
 * tech-startup — Tech/digital roles preset.
 *
 * Compact density + tech-green palette + modern-sans typography. Projects
 * block promoted right after Summary (before Experience) — for engineers,
 * recent shipped projects are often more interesting than where you sat
 * for the last 5 years. Skills block prominently displayed mid-page.
 *
 * Best for: software engineers, designers, data scientists, anyone where
 * "what have you actually built" matters more than "where have you sat".
 *
 * The compact density makes it ATS-friendly for tech recruiters who scan
 * dozens of CVs per day.
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  { id: 'ts-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },
  { id: 'ts-summary', type: 'summary', order: 1, column: 'main', visible: true, style: {} },
  { id: 'ts-skills', type: 'skills', order: 2, column: 'main', visible: true, style: {} },
  { id: 'ts-projects', type: 'projects', order: 3, column: 'main', visible: true, style: {} },
  { id: 'ts-experience', type: 'experience', order: 4, column: 'main', visible: true, style: {} },
  { id: 'ts-education', type: 'education', order: 5, column: 'main', visible: true, style: {} },
  { id: 'ts-certifications', type: 'certifications', order: 6, column: 'main', visible: true, style: {} },
  { id: 'ts-strengths', type: 'strengths', order: 7, column: 'main', visible: true, style: {} },
  { id: 'ts-languages', type: 'languages', order: 8, column: 'main', visible: true, style: {} },
  { id: 'ts-interests', type: 'interests', order: 9, column: 'main', visible: true, style: {} },
];

export const TECH_STARTUP: Document = {
  id: 'preset-tech-startup',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Tech Startup',
  language: 'en',
  preset: 'tech-startup',
  layout: 'single-column',
  theme: {
    palette: 'tech-green',
    typography: 'modern-sans',
    density: 'compact',
  },
  blocks,
  isPublic: false,
  createdAt: '2026-05-12T00:00:00Z',
  updatedAt: '2026-05-12T00:00:00Z',
};
