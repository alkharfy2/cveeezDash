/**
 * creative-modern — designed CV with the full decoration surface.
 *
 * Reference design: dark-navy sidebar on the visual right (RTL), wave
 * shape across the top, orange ring on a circular photo, orange pill
 * tabs on sidebar section titles extending outward, dot-line decoration
 * on main-column section titles, name in large accent color.
 *
 * Built on the new theme.decorations field. Every existing preset stays
 * untouched — admins switch to this one when they want a designed look,
 * or clone it via the admin builder and tweak the decorations to taste.
 *
 * Best for: designers, marketing, content creators, anyone who wants a
 * visually distinctive CV that still reads cleanly.
 */

import type { Document, Block } from '../schema';

const blocks: Block[] = [
  // Full-width header — name, photo, contact. Sits above the column split.
  { id: 'cm-header', type: 'header', order: 0, column: 'full', visible: true, style: {} },

  // Main column (visual left in RTL ⇒ "main" with sidebar-right layout)
  { id: 'cm-summary', type: 'summary', order: 1, column: 'main', visible: true, style: {} },
  { id: 'cm-experience', type: 'experience', order: 2, column: 'main', visible: true, style: {} },
  { id: 'cm-languages', type: 'languages', order: 3, column: 'main', visible: true, style: {} },

  // Sidebar (visual right) — short blocks that read as a scan column
  { id: 'cm-education', type: 'education', order: 0, column: 'sidebar', visible: true, style: {} },
  { id: 'cm-skills', type: 'skills', order: 1, column: 'sidebar', visible: true, style: {} },
  { id: 'cm-interests', type: 'interests', order: 2, column: 'sidebar', visible: true, style: {} },
];

export const CREATIVE_MODERN: Document = {
  id: 'preset-creative-modern',
  userId: 'preset',
  profileId: 'sample-profile-001',
  type: 'cv',
  title: 'Creative Modern',
  language: 'en',
  preset: 'creative-modern',
  layout: 'sidebar-right',
  theme: {
    palette: 'classic-navy',
    typography: 'modern-sans',
    density: 'comfortable',
    // Override the palette so the sidebar reads as a deep dark navy and
    // the accent is a punchy orange — matches the reference mockup.
    customColors: {
      primary: '#1f2a37',
      accent: '#f59f3c',
      surface: '#1a2330',
      text: '#1f2937',
      textMuted: '#6b7280',
    },
    decorations: {
      // Photo: circular with thick orange ring (matches the reference)
      photoShape: 'circle',
      photoRingColor: '#f59f3c',
      photoRingWidth: 5,
      // Section titles: pill tabs in the sidebar (extend outward),
      // dot-line minimal treatment in the main column
      sectionTitleStyle: 'dot-line',
      sectionTitleStyleSidebar: 'pill',
      sectionTitleBgColor: '#f59f3c',
      sectionTitleExtendOutward: true,
      // Header treatment + sidebar fill
      headerShape: 'wave',
      headerBandColor: '#f4f1ec',
      sidebarFillColor: '#1a2330',
      // Bullets
      bulletShape: 'disc',
      bulletColor: '#f59f3c',
      // Name treatment — large orange + smaller title beneath
      nameStyle: 'block-accent',
    },
  },
  blocks,
  isPublic: false,
  createdAt: '2026-05-21T00:00:00Z',
  updatedAt: '2026-05-21T00:00:00Z',
};
