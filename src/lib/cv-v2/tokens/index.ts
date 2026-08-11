/**
 * Theme token resolver — merges palette + typography + density into a single
 * ResolvedTheme that templates consume.
 *
 * Templates NEVER hardcode colors/fonts/spacing. They call resolveTheme(theme)
 * once and read from its return value. This is what makes the system scale to N
 * templates: changing a token = changing one file.
 */

export * from './colors';
export * from './typography';
export * from './spacing';

import { COLOR_PALETTES, type ColorPalette } from './colors';
import { TYPOGRAPHY_PRESETS, type TypographyStack } from './typography';

/**
 * ⚠️ DASHBOARD PATCH — every font stack gets an Arabic family behind it.
 *
 * THE BUG THIS FIXES, seen in a real client PDF:
 * The `en` half of every typography preset is a Latin-only family (Poppins,
 * Lato, JetBrains Mono). Those fonts contain NO Arabic glyphs. An English CV
 * whose data still holds Arabic — extremely common here, because the render
 * layer resolves bilingual text as `en || ar`, so an Arabic-only value is used
 * verbatim in an English document — therefore asks Chromium to draw Arabic in a
 * font that cannot draw it.
 *
 * On a developer machine, and in the in-app preview, the OS quietly substitutes
 * a system Arabic font and everything LOOKS correct. Serverless Chromium has no
 * system fonts at all, so the same document prints rows of ▯▯▯ — and the only
 * place that difference shows up is the delivered PDF. The preview actively
 * lies about it.
 *
 * Appending a shipped Arabic family (Cairo — @font-face-registered, travels
 * inside the function) turns a catastrophic failure into, at worst, a cosmetic
 * one: Latin text still renders in the preset's own font because Cairo is never
 * reached for characters the first family covers.
 *
 * Applied HERE, in the theme resolver, rather than by editing 21 presets: one
 * choke point every block already goes through, one place to audit.
 *
 * The cveeez site has the same bug — its bridge and its own English templates
 * print tofu for any Arabic that survives into them.
 */
const ARABIC_FALLBACK = 'Cairo';

function stackWithFallback(pdf: string): string {
  // Already covered — do not append twice or reorder anyone's stack.
  if (/cairo|tajawal|amiri/i.test(pdf)) return pdf;
  return `${pdf}, ${ARABIC_FALLBACK}`;
}

function withArabicFallback(t: TypographyStack): TypographyStack {
  return {
    ar: {
      heading: { pdf: stackWithFallback(t.ar.heading.pdf) },
      body: { pdf: stackWithFallback(t.ar.body.pdf) },
    },
    en: {
      heading: { pdf: stackWithFallback(t.en.heading.pdf) },
      body: { pdf: stackWithFallback(t.en.body.pdf) },
    },
  };
}
import {
  DENSITY_PRESETS,
  type SpacingScale,
  PAGE_DIMENSIONS,
  PAGE_MARGIN_MM,
  MM_TO_PT,
  type PageSizeKey,
} from './spacing';
import type { Decorations, Layout, Theme } from '../schema/document';

/**
 * Fully-resolved page settings (A3/A4). Single home for the clamps so the
 * preview, the print @page rule, and the PDF route all read identical values.
 */
export interface ResolvedPageSettings {
  sizeKey: PageSizeKey;
  /** CSS @page / Puppeteer format value ('A4' | 'letter'). */
  cssSize: string;
  widthMm: number;
  heightMm: number;
  /** Uniform margin in mm when a preset was chosen; null ⇒ density-driven. */
  marginMm: number | null;
  background?: { color?: string };
  watermark?: {
    text?: string;
    imageUrl?: string;
    color?: string;
    /** Double-clamped ≤ 0.5 (schema + here) — the paywall invariant. */
    opacity: number;
    angle: number;
    sizePt?: number;
  };
}

/**
 * Resolve theme.page into concrete geometry + a clamped design watermark.
 * Pure; shared by resolveTheme and the render-pdf route so they can't drift.
 *
 * `atsMode` drops the DESIGN WATERMARK: it is literal <Text> that ATS parsers
 * extract regardless of opacity/rotation/z-index, so leaving it in would inject
 * a spurious string (e.g. "CONFIDENTIAL") mid-résumé — defeating ATS mode's
 * decoration-neutralization for the one decoration that is real text. Page size,
 * margins, and background color are kept (they don't pollute text extraction).
 */
/**
 * Whitelist a CSS color to a SAFE shape. The page background color is
 * interpolated into raw CSS text in wrapCvHtml's <style> block (unlike other
 * theme colors, which land in auto-escaped React inline-style attributes), so a
 * value like "red}body{…" or "red;@import url(…)" would break out of the rule.
 * Accept only hex, a bare named color (letters), or rgb()/rgba()/hsl()/hsla()
 * with numeric-only args — everything with braces/semicolons/@/angle-brackets is
 * rejected. Returns the trimmed color or undefined.
 */
function safeCssColor(c: string | undefined): string | undefined {
  if (!c) return undefined;
  const s = c.trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return s;
  if (/^[a-zA-Z]+$/.test(s)) return s; // named color (e.g. "white")
  if (/^(?:rgb|rgba|hsl|hsla)\(\s*[0-9.,%\s/]+\)$/.test(s)) return s;
  return undefined;
}

export function resolvePageSettings(theme: Theme, atsMode: boolean = false): ResolvedPageSettings {
  const page = theme.page;
  const sizeKey: PageSizeKey = page?.size === 'letter' ? 'letter' : 'a4';
  const dim = PAGE_DIMENSIONS[sizeKey];
  const marginMm = page?.margin ? PAGE_MARGIN_MM[page.margin] : null;
  const wm = atsMode ? undefined : page?.watermark;
  const watermark =
    wm && (wm.text || wm.imageUrl)
      ? {
          text: wm.text,
          imageUrl: wm.imageUrl,
          color: wm.color,
          opacity: Math.min(0.5, Math.max(0, Number.isFinite(wm.opacity) ? (wm.opacity as number) : 0.12)),
          angle: Math.min(90, Math.max(-90, wm.angle ?? -30)),
          sizePt: wm.sizePt,
        }
      : undefined;
  const bgColor = safeCssColor(page?.background?.color);
  return {
    sizeKey,
    cssSize: dim.cssSize,
    widthMm: dim.widthMm,
    heightMm: dim.heightMm,
    marginMm,
    background: bgColor ? { color: bgColor } : undefined,
    watermark,
  };
}

export interface ResolvedTheme {
  // `link` is a derived channel (not stored on the base palettes): the color
  // used for clickable contact/URL text. Defaults to the palette `accent` and
  // is overridable per-document via theme.customColors.link — so a user can
  // recolor every hyperlink on the CV from one control.
  colors: ColorPalette & { link: string };
  typography: TypographyStack;
  spacing: SpacingScale;
  /**
   * The document's layout — passed through here as a render-time
   * context so blocks (and their SectionWrapper) can pick layout-aware
   * decoration variants (e.g. "extend pill outward" needs to know which
   * physical side of the sidebar borders the main column). Set by
   * resolveTheme when the caller passes a layout; defaults to
   * 'single-column' so existing call sites keep working.
   */
  layout: Layout;
  /**
   * ATS Mode flag. When true, visual-only renderings (skill bars,
   * dots, donuts, QR codes, etc.) MUST fall back to their text
   * equivalents so ATS parsers can extract the underlying data.
   * Drives a "📋 ATS Mode" toggle in the editor toolbar. Defaults
   * to false (the visual mode renders).
   */
  atsMode: boolean;
  /**
   * Optional visual decorations from theme.decorations. Components read
   * this and apply per-piece styling (photo ring, section title shape,
   * header banner, sidebar fill, bullets). Always present — defaults
   * filled in for an undefined input.
   */
  decorations: Required<{
    photoShape: NonNullable<Decorations['photoShape']>;
    photoRingColor: string | undefined;
    photoRingWidth: number;
    sectionTitleStyle: NonNullable<Decorations['sectionTitleStyle']>;
    sectionTitleStyleSidebar: NonNullable<Decorations['sectionTitleStyle']>;
    sectionTitleBgColor: string | undefined;
    sectionTitleExtendOutward: boolean;
    sideStripe: Decorations['sideStripe'];
    headerBandPosition: NonNullable<Decorations['headerBandPosition']>;
    headerShape: NonNullable<Decorations['headerShape']>;
    headerBandColor: string | undefined;
    sidebarFillColor: string | undefined;
    bulletShape: NonNullable<Decorations['bulletShape']>;
    bulletColor: string | undefined;
    nameStyle: NonNullable<Decorations['nameStyle']>;
  }>;
  /** Resolved page geometry + design watermark (A3/A4). Always present. */
  page: ResolvedPageSettings;
  /** Sidebar fraction (0.2–0.45) for sidebar layouts; undefined ⇒ layout default. */
  columnRatio?: number;
}

export function resolveTheme(
  theme: Theme,
  layout: ResolvedTheme['layout'] = 'single-column',
  atsMode: boolean = false,
): ResolvedTheme {
  const baseColors = COLOR_PALETTES[theme.palette];
  const merged = theme.customColors
    ? { ...baseColors, ...(theme.customColors as Partial<ColorPalette>) }
    : baseColors;
  // Derive the hyperlink color: an explicit customColors.link wins, else the
  // palette accent (the documented "links, dates, metrics" channel). Added
  // here so every block reads one canonical `colors.link` and a single
  // ColorCustomizer control recolors all hyperlinks at once.
  const link = theme.customColors?.link ?? merged.accent;
  // Page background color (A3/A4) overrides the palette background so the whole
  // page sheet paints in the chosen color — every block already reads
  // pageStyles.page.backgroundColor from colors.background, so this one line
  // flows through with no block change. atsMode drops the design watermark.
  const page = resolvePageSettings(theme, atsMode);
  const colors = { ...merged, link, background: page.background?.color ?? merged.background };

  // Global font-size multiplier (editor's XS→XL control). Clamp to a sane
  // band so a corrupt value can never blow up the PDF layout. 1 = unchanged.
  const baseSpacing = DENSITY_PRESETS[theme.density];
  const rawScale = theme.fontScale ?? 1;
  const scale = Math.min(1.3, Math.max(0.8, Number.isFinite(rawScale) ? rawScale : 1));
  // Vertical rhythm is scaled alongside fontSize so XL text doesn't crowd at
  // fixed gaps (and XS doesn't leave huge gaps). Dampened (0.6×) so the rhythm
  // grows more gently than the type, and floored at 1pt so the tightest gaps
  // never collapse to 0. Page margins (physical A4 safe area) and lineHeight (a
  // unitless multiplier already applied on the scaled fontSize) are NOT scaled.
  const gapScale = 1 + (scale - 1) * 0.6;
  const spacing =
    scale === 1
      ? baseSpacing
      : {
          ...baseSpacing,
          fontSize: {
            h1: Math.round(baseSpacing.fontSize.h1 * scale),
            h2: Math.round(baseSpacing.fontSize.h2 * scale),
            h3: Math.round(baseSpacing.fontSize.h3 * scale),
            body: Math.round(baseSpacing.fontSize.body * scale),
            small: Math.round(baseSpacing.fontSize.small * scale),
          },
          sectionGap: Math.round(baseSpacing.sectionGap * gapScale),
          itemGap: Math.round(baseSpacing.itemGap * gapScale),
          paragraphGap: Math.max(1, Math.round(baseSpacing.paragraphGap * gapScale)),
          bulletGap: Math.max(1, Math.round(baseSpacing.bulletGap * gapScale)),
        };

  // Resolve decorations — every field gets a baked-in default so render
  // components never need to null-check. Plain CVs use these defaults
  // (which match the historical look); designed templates override.
  //
  // ATS MODE neutralizes the decorations that actually hurt machine parsing —
  // NOT just the skill charts/QR (blocks handle those). Colored header bands,
  // pill/full-bar/bar section titles, sidebar fills, and side stripes all
  // confuse ATS text extraction, so in ATS mode titles fall back to a plain
  // underline and every decorative fill/band/stripe is dropped. CvDocument
  // separately forces a single-column linear flow in ATS mode (the absolute
  // multi-column sidebar is the biggest parser killer). Photo is left as-is
  // (neutral to text extraction).
  const d = theme.decorations ?? {};
  const decorations = {
    photoShape: d.photoShape ?? ('circle' as const),
    photoRingColor: d.photoRingColor,
    photoRingWidth: d.photoRingWidth ?? 2,
    sectionTitleStyle: atsMode ? ('underline' as const) : (d.sectionTitleStyle ?? ('underline' as const)),
    sectionTitleStyleSidebar: atsMode
      ? ('underline' as const)
      : (d.sectionTitleStyleSidebar ?? d.sectionTitleStyle ?? ('underline' as const)),
    sectionTitleBgColor: atsMode ? undefined : d.sectionTitleBgColor,
    sectionTitleExtendOutward: atsMode ? false : (d.sectionTitleExtendOutward ?? false),
    sideStripe: atsMode ? undefined : d.sideStripe,
    headerBandPosition: d.headerBandPosition ?? ('full' as const),
    headerShape: atsMode ? ('flat' as const) : (d.headerShape ?? ('flat' as const)),
    headerBandColor: atsMode ? undefined : d.headerBandColor,
    sidebarFillColor: atsMode ? undefined : d.sidebarFillColor,
    bulletShape: d.bulletShape ?? ('disc' as const),
    bulletColor: atsMode ? undefined : d.bulletColor,
    nameStyle: atsMode ? ('inline' as const) : (d.nameStyle ?? ('inline' as const)),
  };

  // Heading-size multiplier (A2) — scales the name + section-title sizes on top
  // of density/fontScale, leaving body/small untouched. Belt-and-braces clamp
  // like fontScale so a corrupt hand-edited value can't blow up the layout.
  const rawHeading = theme.headingScale ?? 1;
  const headingScale = Math.min(1.4, Math.max(0.8, Number.isFinite(rawHeading) ? rawHeading : 1));
  const spacingScaled =
    headingScale === 1
      ? spacing
      : {
          ...spacing,
          fontSize: {
            ...spacing.fontSize,
            h1: Math.round(spacing.fontSize.h1 * headingScale),
            h2: Math.round(spacing.fontSize.h2 * headingScale),
            h3: Math.round(spacing.fontSize.h3 * headingScale),
          },
        };

  // Page-margin preset (A3/A4) overrides the density-driven page margins on ALL
  // FOUR sides so the preview (Page padding) honors it; the print @page rule is
  // fed the SAME mm value by the render-pdf route, keeping preview + PDF in sync.
  const spacingFinal =
    page.marginMm != null
      ? {
          ...spacingScaled,
          pageMarginTop: Math.round(page.marginMm * MM_TO_PT),
          pageMarginBottom: Math.round(page.marginMm * MM_TO_PT),
          pageMarginX: Math.round(page.marginMm * MM_TO_PT),
        }
      : spacingScaled;

  // Sidebar column ratio (A3/A4) — clamped 0.2–0.45; undefined ⇒ layout default.
  const rawRatio = theme.columnRatio;
  const columnRatio =
    rawRatio != null && Number.isFinite(rawRatio)
      ? Math.min(0.45, Math.max(0.2, rawRatio))
      : undefined;

  return {
    colors,
    typography: withArabicFallback(TYPOGRAPHY_PRESETS[theme.typography]),
    spacing: spacingFinal,
    layout,
    atsMode,
    decorations,
    page,
    columnRatio,
  };
}

/**
 * Return a clone of a ResolvedTheme with every font-size token multiplied by
 * `factor` (clamped 0.7–1.5). Used by the renderBlock seam for per-block font
 * scaling (A2) — one place scales all block components. Colors, spacing gaps,
 * and decorations are untouched. factor === 1 returns the theme unchanged.
 */
export function scaleThemeFonts(theme: ResolvedTheme, factor: number): ResolvedTheme {
  const f = Math.min(1.5, Math.max(0.7, Number.isFinite(factor) ? factor : 1));
  if (f === 1) return theme;
  const fs = theme.spacing.fontSize;
  return {
    ...theme,
    spacing: {
      ...theme.spacing,
      fontSize: {
        h1: Math.round(fs.h1 * f),
        h2: Math.round(fs.h2 * f),
        h3: Math.round(fs.h3 * f),
        body: Math.round(fs.body * f),
        small: Math.round(fs.small * f),
      },
    },
  };
}
