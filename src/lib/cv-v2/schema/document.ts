/**
 * Document — an instance of a CV or Portfolio.
 *
 * A user can have many Documents (e.g. "CV for tech jobs", "CV for academic",
 * "Portfolio for design clients").
 *
 * OWNERSHIP MODEL (changed 2026-07-20 — the "one CV, one document" fix):
 * a Document owns BOTH its design recipe (preset + theme + layout + blocks) AND
 * its CONTENT (`profile`). Previously all content lived in ONE global profile
 * doc (`users/{uid}/cv-v2/profile`) that every Document pointed at, so every CV
 * rendered byte-identical content and editing one rewrote them all.
 *
 * `profile` is OPTIONAL so every pre-existing document keeps rendering exactly
 * what it renders today: the load path resolves content as
 *     document.profile ?? <global master profile> ?? emptyProfile
 * and the first save of a legacy document copies the resolved content INTO it
 * (copy-on-write migration — no batch migration, no data loss).
 *
 * The global profile is demoted to a SEED (used to prefill a brand-new CV) and
 * is no longer written on every edit.
 */

import { z } from 'zod';
import { BlockSchema } from './block';
import { ProfileSchema } from './profile';

export const DocumentTypeSchema = z.enum(['cv', 'portfolio']);
export type DocumentType = z.infer<typeof DocumentTypeSchema>;

export const DocumentLanguageSchema = z.enum(['ar', 'en', 'bilingual']);
export type DocumentLanguage = z.infer<typeof DocumentLanguageSchema>;
// 'bilingual' = render both languages side-by-side (Saudi Formal preset)

export const LayoutSchema = z.enum([
  'single-column',
  'sidebar-left',
  'sidebar-right',
  'two-column-equal',
  'bilingual-side-by-side',  // ar on one side, en on the other — for Saudi Formal
  // Hybrid layouts (added 2026-05 to unlock the visual diversity the owner
  // flagged) — see ROADMAP_ADMIN_TEMPLATE_BUILDER_2026.md Day 5-6.
  'three-column',            // narrow sidebar + main + extras column
  'grid-4',                  // 2×2 card grid — portfolio-leaning recipes
]);
export type Layout = z.infer<typeof LayoutSchema>;

export const PaletteIdSchema = z.enum([
  'classic-navy',
  'modern-teal',
  'executive-black',
  'warm-burgundy',
  'creative-purple',
  'tech-green',
  'formal-gray',
  'saudi-green',
]);
export type PaletteId = z.infer<typeof PaletteIdSchema>;

export const TypographyIdSchema = z.enum([
  'modern-sans',
  'classic-serif',
  'tech-mono',
  'arabic-traditional',
]);
export type TypographyId = z.infer<typeof TypographyIdSchema>;

export const DensityIdSchema = z.enum(['compact', 'comfortable', 'spacious']);
export type DensityId = z.infer<typeof DensityIdSchema>;

/**
 * Built-in preset IDs shipped in code. These stay as a closed set so the
 * editor can attach default labels, audit gates can target them, and we
 * have a stable fallback when a custom template gets deleted from
 * Firestore mid-session.
 */
export const BUILTIN_PRESET_IDS = [
  'classic-professional',
  'modern-two-column',
  'executive',
  'tech-startup',
  'saudi-formal',
  'academic',
  'creative',
  'creative-modern',
  'executive-bars',
  'rose-soft',
  'side-stripe-blue',
  'minimal-pro',
  'eu-format',
  // Day 5-6 hybrid-layout demos.
  'trio-corporate',
  'portfolio-grid',
  'split-magazine',
  'monaco-elite',
  // New presets (2026-07-04)
  'canadian-clean',
  'bilingual-diplomat',
  'editorial-gazette',
  'night-onyx',
] as const;
export type BuiltinPresetId = (typeof BUILTIN_PRESET_IDS)[number];

/**
 * Preset identity on a Document. Historically a closed enum of the 9
 * built-ins; relaxed to any kebab-case id so admin-authored templates
 * (`custom-<slug>`) can be stored on Documents and resolved at render
 * time against the Firestore catalog. Format constraint keeps Firestore
 * doc ids safe and prevents path traversal.
 */
export const PresetIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(
    /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/,
    'preset id must be kebab-case (no leading/trailing hyphen)',
  );
export type PresetId = z.infer<typeof PresetIdSchema>;

export function isBuiltinPreset(id: string): id is BuiltinPresetId {
  return (BUILTIN_PRESET_IDS as readonly string[]).includes(id);
}

/**
 * Visual decoration controls — the difference between "plain box layout"
 * and a designed CV. Every field is optional; absent values render the
 * baseline plain treatment so existing documents stay byte-identical.
 *
 * - `photoShape`: circle (default), square, rounded
 * - `photoRingColor` / `photoRingWidth`: explicit ring around the photo
 *   that doesn't track theme.colors.primary
 * - `sectionTitleStyle`:
 *     'underline' (default — current behavior)
 *     'pill'      — section title sits inside a rounded background tab,
 *                   used for sidebar layouts where the tab can extend out
 *     'dot-line'  — small accent dot + thin line under the title
 *     'bar'       — heavy left-side vertical bar next to the title
 * - `headerShape`: 'flat' (default) | 'wave' | 'curve' — top-of-page
 *   decoration treatment
 * - `sidebarFillColor`: explicit override for the sidebar column
 *   background; absent ⇒ inherits theme.surface
 * - `bulletShape` / `bulletColor`: list/experience bullet styling
 * - `nameStyle`: 'inline' (default) | 'block-accent' — name big-accent
 *   color, job title below in a quieter weight, used by creative-modern
 */
export const DecorationsSchema = z.object({
  photoShape: z.enum(['circle', 'square', 'rounded']).optional(),
  photoRingColor: z.string().optional(),
  photoRingWidth: z.number().min(0).max(12).optional(),
  sectionTitleStyle: z
    .enum([
      'underline',
      'pill',
      'dot-line',
      'bar',
      // 'full-bar' = full-width dark bar with white text — common in the
      // "executive black" template family the owner referenced
      'full-bar',
      // 'plain' = no decoration at all (just the heading text)
      'plain',
    ])
    .optional(),
  /** Override style for sidebar-column sections. Falls back to sectionTitleStyle when absent. */
  sectionTitleStyleSidebar: z
    .enum(['underline', 'pill', 'dot-line', 'bar', 'full-bar', 'plain'])
    .optional(),
  /** Optional vertical accent stripe on a page edge (e.g. thin colored bar on the right). */
  sideStripe: z
    .object({
      side: z.enum(['start', 'end']),
      width: z.number().min(1).max(48),
      color: z.string(),
    })
    .optional(),
  /** Header band positioning — 'full' (default), 'partial-end', 'partial-start'. */
  headerBandPosition: z
    .enum(['full', 'partial-start', 'partial-end'])
    .optional(),
  sectionTitleBgColor: z.string().optional(),
  /** When true and layout has a sidebar, pill titles extend outward. */
  sectionTitleExtendOutward: z.boolean().optional(),
  headerShape: z.enum(['flat', 'wave', 'curve']).optional(),
  headerBandColor: z.string().optional(),
  sidebarFillColor: z.string().optional(),
  bulletShape: z.enum(['disc', 'square', 'dash']).optional(),
  bulletColor: z.string().optional(),
  nameStyle: z.enum(['inline', 'block-accent']).optional(),
});
export type Decorations = z.infer<typeof DecorationsSchema>;

// ── Page-level design (A3/A4) ────────────────────────────────────────────
// Page size, margins, background, and an optional DESIGN watermark. All fields
// optional so existing documents stay byte-identical (absent ⇒ A4 + density
// margins + white page + no design watermark). The design watermark is entirely
// separate from the server-authoritative free-tier watermark — see render-pdf.
export const PageSizeSchema = z.enum(['a4', 'letter']);
export type PageSize = z.infer<typeof PageSizeSchema>;

/** Uniform margin preset → resolved to mm in resolveTheme
 *  (narrow=10 / normal=14 / wide=20). Absent ⇒ density-driven margins. */
export const PageMarginSchema = z.enum(['narrow', 'normal', 'wide']);
export type PageMargin = z.infer<typeof PageMarginSchema>;

export const PageBackgroundSchema = z.object({
  color: z.string().optional(),
  // NOTE: full-bleed multi-page background IMAGE is deferred (Chromium won't
  // repeat a Page-element background per printed sheet). The field is reserved;
  // the current render honors `color` only.
  imageUrl: z.string().max(2048).optional(),
  imageOpacity: z.number().min(0).max(1).optional(),
});
export type PageBackground = z.infer<typeof PageBackgroundSchema>;

export const DesignWatermarkSchema = z.object({
  text: z.string().max(40).optional(),
  imageUrl: z.string().max(2048).optional(),
  color: z.string().optional(),
  // The .max(0.5) is the schema-level half of the paywall invariant: a design
  // watermark can never be opaque enough to hide content or the free-tier badge.
  opacity: z.number().min(0).max(0.5).default(0.12),
  angle: z.number().min(-90).max(90).optional(),
  sizePt: z.number().min(8).max(140).optional(),
});
export type DesignWatermark = z.infer<typeof DesignWatermarkSchema>;

export const PageSettingsSchema = z.object({
  size: PageSizeSchema.default('a4'),
  margin: PageMarginSchema.optional(),
  background: PageBackgroundSchema.optional(),
  watermark: DesignWatermarkSchema.optional(),
});
export type PageSettings = z.infer<typeof PageSettingsSchema>;

export const ThemeSchema = z.object({
  palette: PaletteIdSchema.default('classic-navy'),
  typography: TypographyIdSchema.default('modern-sans'),
  density: DensityIdSchema.default('comfortable'),
  // Page-level design (A3/A4). Optional — absent ⇒ current A4 defaults.
  page: PageSettingsSchema.optional(),
  // Sidebar main-column ratio for the sidebar/two-column layouts: the FRACTION
  // of page width the sidebar takes (0.2–0.45). Absent ⇒ layout default
  // (35% sidebar, or 50% for two-column-equal). Ignored on non-sidebar layouts.
  columnRatio: z.number().min(0.2).max(0.45).optional(),
  // Optional: override individual palette colors without forking the palette
  customColors: z.record(z.string(), z.string()).optional(),
  // Optional global font-size multiplier (XS→XL control in the editor's
  // bottom toolbar). 1 = the density preset's sizes unchanged. Clamped on
  // apply in resolveTheme(). Additive + backward-compatible (absent ⇒ 1).
  fontScale: z.number().optional(),
  // Optional heading-size multiplier (A2) — scales the name + section-title
  // sizes independently of body text. 1 = unchanged. Clamped 0.8–1.4 in
  // resolveTheme(). Additive + backward-compatible (absent ⇒ 1).
  headingScale: z.number().optional(),
  decorations: DecorationsSchema.optional(),
});
export type Theme = z.infer<typeof ThemeSchema>;

export const DocumentSchema = z.object({
  id: z.string(),
  userId: z.string(),
  /**
   * @deprecated Dangling FK — never resolved anything (every preset shipped the
   * placeholder 'sample-profile-001'). Content now lives on `profile` below.
   * Kept on the schema so older code paths that still read/copy it keep type-
   * checking and a merge:false save can't drop it from existing documents.
   */
  profileId: z.string(),
  type: DocumentTypeSchema,
  title: z.string().default(''),       // user-visible label, e.g. "CV for Aramco"
  language: DocumentLanguageSchema.default('en'),
  preset: PresetIdSchema.default('classic-professional'),
  layout: LayoutSchema.default('single-column'),
  theme: ThemeSchema.default(() => ThemeSchema.parse({})),
  blocks: z.array(BlockSchema).default([]),
  /**
   * This CV's OWN content. Optional for backward compatibility: a document
   * written before 2026-07-20 has no `profile`, and the load path falls back to
   * the user's global master profile so it renders exactly as it did before.
   * The first save after that stamps the resolved content in here, after which
   * the document is fully self-contained and can never be contaminated by an
   * edit to another CV.
   */
  profile: ProfileSchema.optional(),
  /** When true, the doc is readable at /cv/{uid}/{docId} without authentication. */
  isPublic: z.boolean().default(false),
  /**
   * Public share slug claimed via /api/cv-v2/slug. Written server-side with
   * merge:true and mirrored into the client document by SharePanel; declared
   * here as an optional first-class field so a full merge:false save can't
   * silently drop it on round-trip.
   */
  slug: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Document = z.infer<typeof DocumentSchema>;
