/**
 * rose-soft — pink/rose pastel palette with rounded photo + gentle bars.
 *
 * Reference: the "Sara Hadid" / "accountant" template (image, row 1
 * column 3). Soft warm-burgundy palette, rounded-square photo, section
 * titles inside a tinted background band (not stark contrast like
 * executive-bars). Sidebar-left layout in the original; we mirror that.
 *
 * Demonstrates: warm-burgundy palette + 'bar' titles + photoShape=rounded
 * + headerShape='curve' to soften the top edge.
 *
 * Best for: creative-adjacent professional roles (accountant, admin,
 * marketing assistant, content creator) where warmth reads better than
 * stark business design.
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  { id: 'rs-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },
  { id: 'rs-summary', type: 'summary', order: 1, column: 'main', visible: true, style: {} },
  { id: 'rs-experience', type: 'experience', order: 2, column: 'main', visible: true, style: {} },
  { id: 'rs-education', type: 'education', order: 0, column: 'sidebar', visible: true, style: {} },
  { id: 'rs-skills', type: 'skills', order: 1, column: 'sidebar', visible: true, style: {} },
  { id: 'rs-languages', type: 'languages', order: 2, column: 'sidebar', visible: true, style: {} },
  { id: 'rs-interests', type: 'interests', order: 3, column: 'sidebar', visible: true, style: {} },
];

export const ROSE_SOFT: Document = {
  id: 'preset-rose-soft',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Rose Soft',
  language: 'en',
  preset: 'rose-soft',
  layout: 'sidebar-left',
  theme: {
    palette: 'warm-burgundy',
    typography: 'modern-sans',
    density: 'comfortable',
    customColors: {
      // Soft rose palette — deep wine name color for contrast against the
      // pastel rose band, dusty rose accent for hits of color in titles.
      primary: '#5c2333',     // deep wine — the name uses this when not block-accent
      accent: '#7b2c45',      // wine accent — used by block-accent name on light bg
      surface: '#f7e8e9',
      background: '#fffafa',
      text: '#3a2c2e',
      textMuted: '#7d5e64',
      border: '#e8c8c8',
    },
    decorations: {
      photoShape: 'rounded',
      photoRingColor: '#c47a8a',
      photoRingWidth: 3,
      sectionTitleStyle: 'bar',
      sectionTitleStyleSidebar: 'bar',
      sectionTitleBgColor: '#c47a8a',
      headerShape: 'curve',
      headerBandColor: '#f7e8e9',
      sidebarFillColor: '#f7e8e9',
      bulletColor: '#c47a8a',
      nameStyle: 'block-accent',
    },
  },
  blocks,
  isPublic: false,
  createdAt: '2026-05-21T00:00:00Z',
  updatedAt: '2026-05-21T00:00:00Z',
};
