/**
 * Block — a composable unit inside a Document.
 *
 * A block is a placement instruction: "render block of type X at position Y in column Z,
 * with these visibility and style overrides". The block reads its actual content from
 * the Profile (block.type → which Profile field).
 *
 * The exception is 'custom-text', which carries its own content in customContent —
 * that's how users add free-form sections without polluting their Profile.
 */

import { z } from 'zod';

export const BlockTypeSchema = z.enum([
  // Core sections (data lives in Profile)
  'header',
  'summary',
  'experience',
  'education',
  'skills',
  'languages',
  'certifications',
  'projects',
  'awards',
  'volunteer',
  'interests',
  'references',
  'strengths',
  'gcc-info',
  'portfolio-link',

  // Phase 21 — extended custom block types
  'publications',
  'courses',
  'social-links',

  // Layout-only blocks
  'custom-text',
  'spacer',
  'divider',
  // Phase 25 — QR code block linking to portfolio/LinkedIn/vCard. ATS-safe
  // fallback: in ATS Mode it renders as a plain-text URL.
  'qr-code',
]);
export type BlockType = z.infer<typeof BlockTypeSchema>;

export const BlockColumnSchema = z.enum(['main', 'sidebar', 'full', 'extras']);
export type BlockColumn = z.infer<typeof BlockColumnSchema>;
// 'extras' = third column for the three-column layout. Treated as 'sidebar'
// by single-sidebar layouts so a block authored for three-column still
// renders sanely when an admin switches the layout to sidebar-left.

/**
 * Visualization mode for skill-like blocks (skills, languages). Defaults
 * to 'text' (ATS-safe pills). The other modes render proficiency
 * visually — they all include an aria-label and a plain-text fallback
 * so ATS parsers can still extract the underlying skill names.
 *
 *   - text   — pills (current default, ATS-safest)
 *   - bars   — horizontal progress bars per item
 *   - dots   — 5-dot rating per item (●●●●○ = 4/5)
 *   - donut  — small SVG donut showing percent
 */
export const SkillRenderModeSchema = z.enum(['text', 'bars', 'dots', 'donut']);
export type SkillRenderMode = z.infer<typeof SkillRenderModeSchema>;

export const BlockStyleSchema = z.object({
  marginTop: z.number().optional(),
  marginBottom: z.number().optional(),
  paddingX: z.number().optional(),
  paddingY: z.number().optional(),
  backgroundColor: z.string().optional(),
  borderColor: z.string().optional(),
  titleColor: z.string().optional(),
  showTitle: z.boolean().optional(),
  // Override default section title (e.g. "Experience" → "Career Highlights")
  customTitle: z.object({ ar: z.string(), en: z.string() }).optional(),
  /**
   * Visualization mode for skill-like blocks. Only honored by
   * SkillsBlock + LanguagesBlock; other blocks ignore. Defaults to
   * 'text' (the current ATS-safe pill render).
   */
  skillRenderMode: SkillRenderModeSchema.optional(),
  /**
   * Per-block font-size multiplier (A2). 1 = the theme size unchanged. Clamped
   * 0.7–1.5 at the render seam (renderBlock) so a corrupt value can't blow up
   * the layout. Scales every text size in the block uniformly.
   */
  fontScale: z.number().optional(),
  /**
   * Per-block text alignment (A2). Logical start/center/end → resolved to a
   * physical left/right/center per language at each consumer (must be explicit —
   * directedStyle stamps textAlign:'right' on Arabic when unset). Honored by
   * header, summary, and custom-text blocks in v1.
   */
  align: z.enum(['start', 'center', 'end']).optional(),
});
export type BlockStyle = z.infer<typeof BlockStyleSchema>;

/**
 * Config for the QR code block. Only meaningful when block.type === 'qr-code';
 * ignored otherwise. Defaults below are picked so a block with no config
 * still renders something sensible (a small portfolio-link QR).
 */
export const QrConfigSchema = z.object({
  /**
   * What the QR encodes:
   *   'url'   — a single URL (typical portfolio/LinkedIn link)
   *   'vcard' — a vCard 3.0 contact card built from the Profile's contact
   *             fields at render time. No URL needed.
   *   'text'  — arbitrary text (e.g. a long bio summary).
   */
  encode: z.enum(['url', 'vcard', 'text']).default('url'),
  /** When encode === 'url' or 'text', the value to encode. */
  value: z.string().default(''),
  /** Display size of the QR in the rendered CV. */
  size: z.enum(['sm', 'md', 'lg']).default('md'),
  /** Optional small label rendered below the QR (e.g. "Scan for portfolio"). */
  label: z.object({ ar: z.string(), en: z.string() }).optional(),
});
export type QrConfig = z.infer<typeof QrConfigSchema>;

export const BlockSchema = z.object({
  id: z.string(),
  type: BlockTypeSchema,
  order: z.number(),                          // 0-indexed position within its column
  column: BlockColumnSchema.default('main'),
  visible: z.boolean().default(true),
  style: BlockStyleSchema.default({}),

  // Only used by 'custom-text' blocks; ignored for data-bound blocks.
  customContent: z.object({ ar: z.string(), en: z.string() }).optional(),
  // Only used by 'qr-code' blocks; ignored otherwise.
  qrConfig: QrConfigSchema.optional(),
});
export type Block = z.infer<typeof BlockSchema>;

export const ALL_BLOCK_TYPES = BlockTypeSchema.options;
