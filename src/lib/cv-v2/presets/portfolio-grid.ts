/**
 * portfolio-grid — 2×2 grid of "cards" below a full-width header.
 *
 * Each section becomes a bordered card sized to half the page width.
 * Designed for portfolio-leaning CVs (designers, product folks, agency
 * creatives) where the visual structure says "here are 4 things to
 * know about me" — typically experience + projects + skills + education.
 *
 * Best for: designers, product managers, agency creatives, anyone
 * presenting a portfolio-style identity rather than a chronological CV.
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  { id: 'pg-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },
  // 4 cells of the 2×2 grid — order decides placement.
  { id: 'pg-experience', type: 'experience', order: 1, column: 'main', visible: true, style: {} },
  { id: 'pg-projects', type: 'projects', order: 2, column: 'main', visible: true, style: {} },
  { id: 'pg-skills', type: 'skills', order: 3, column: 'main', visible: true, style: {} },
  { id: 'pg-education', type: 'education', order: 4, column: 'main', visible: true, style: {} },
];

export const PORTFOLIO_GRID: Document = {
  id: 'preset-portfolio-grid',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Portfolio Grid',
  language: 'en',
  preset: 'portfolio-grid',
  layout: 'grid-4',
  theme: {
    palette: 'creative-purple',
    typography: 'modern-sans',
    density: 'comfortable',
    decorations: {
      headerShape: 'curve',
      photoShape: 'rounded',
      nameStyle: 'block-accent',
      sectionTitleStyle: 'pill',
    },
  },
  blocks,
  isPublic: false,
  createdAt: '2026-05-22T00:00:00Z',
  updatedAt: '2026-05-22T00:00:00Z',
};
