/**
 * canadian-clean — ATS-first single-column résumé for the Canadian market.
 *
 * Deliberately plain: single column, underline section titles, spacious
 * density, text-mode skills/languages (no bars/dots), no decorative header.
 * Canadian résumé convention omits the photo + personal/marital info — the
 * gallery tab guides users to do that; the layout itself is parser-safe.
 *
 * Best for: candidates applying to Canadian employers, immigration profiles,
 * and anyone who wants the safest possible ATS pass. Free (funnel entry).
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  { id: 'cc-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },
  { id: 'cc-summary', type: 'summary', order: 1, column: 'main', visible: true, style: {} },
  { id: 'cc-experience', type: 'experience', order: 2, column: 'main', visible: true, style: {} },
  { id: 'cc-education', type: 'education', order: 3, column: 'main', visible: true, style: {} },
  { id: 'cc-skills', type: 'skills', order: 4, column: 'main', visible: true, style: { skillRenderMode: 'text' } },
  { id: 'cc-certifications', type: 'certifications', order: 5, column: 'main', visible: true, style: {} },
  { id: 'cc-languages', type: 'languages', order: 6, column: 'main', visible: true, style: { skillRenderMode: 'text' } },
  { id: 'cc-volunteer', type: 'volunteer', order: 7, column: 'main', visible: true, style: {} },
];

export const CANADIAN_CLEAN: Document = {
  id: 'preset-canadian-clean',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Canadian Clean',
  language: 'en',
  preset: 'canadian-clean',
  layout: 'single-column',
  theme: {
    palette: 'formal-gray',
    typography: 'modern-sans',
    density: 'spacious',
    decorations: {
      sectionTitleStyle: 'underline',
      photoShape: 'circle',
      photoRingWidth: 0,
      nameStyle: 'inline',
      bulletShape: 'disc',
    },
  },
  blocks,
  isPublic: false,
  createdAt: '2026-07-04T00:00:00Z',
  updatedAt: '2026-07-04T00:00:00Z',
};
