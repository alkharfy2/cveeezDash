/**
 * side-stripe-blue — vertical accent stripe on the page edge, navy + slate.
 *
 * Reference: the "Salma Saleh" / "professional photographer" template
 * (image, row 2 column 3). A thin dark navy stripe runs full-height on
 * the right edge of the page; the photo is a clean circle in the
 * header; section titles use the 'bar' style with a colored vertical
 * accent next to each heading. Two-column-equal split so the photo
 * portrait + summary share the top, with experience flowing below.
 *
 * Demonstrates: sideStripe primitive, bar-style section titles,
 * two-column-equal layout, layered classic-navy palette.
 *
 * Best for: photographers, architects, anyone whose work is visually
 * portfolio-driven and benefits from a quiet, sophisticated chrome.
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  { id: 'ss-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },
  { id: 'ss-summary', type: 'summary', order: 1, column: 'main', visible: true, style: {} },
  { id: 'ss-experience', type: 'experience', order: 2, column: 'main', visible: true, style: {} },
  { id: 'ss-skills', type: 'skills', order: 3, column: 'main', visible: true, style: {} },
  { id: 'ss-education', type: 'education', order: 0, column: 'sidebar', visible: true, style: {} },
  { id: 'ss-certifications', type: 'certifications', order: 1, column: 'sidebar', visible: true, style: {} },
  { id: 'ss-languages', type: 'languages', order: 2, column: 'sidebar', visible: true, style: {} },
];

export const SIDE_STRIPE_BLUE: Document = {
  id: 'preset-side-stripe-blue',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Side Stripe Blue',
  language: 'en',
  preset: 'side-stripe-blue',
  layout: 'two-column-equal',
  theme: {
    palette: 'classic-navy',
    typography: 'modern-sans',
    density: 'comfortable',
    customColors: {
      primary: '#1e3a5f',
      accent: '#4a90c2',
      text: '#1f2937',
      textMuted: '#6b7280',
    },
    decorations: {
      photoShape: 'circle',
      photoRingColor: '#1e3a5f',
      photoRingWidth: 3,
      sectionTitleStyle: 'bar',
      sectionTitleBgColor: '#1e3a5f',
      sideStripe: {
        side: 'end',
        width: 6,
        color: '#1e3a5f',
      },
      bulletShape: 'square',
      bulletColor: '#4a90c2',
      nameStyle: 'inline',
    },
  },
  blocks,
  isPublic: false,
  createdAt: '2026-05-21T00:00:00Z',
  updatedAt: '2026-05-21T00:00:00Z',
};
