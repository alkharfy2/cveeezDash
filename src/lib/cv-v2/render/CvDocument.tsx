/**
 * CvDocument — top-level renderer that composes a Document from its block list.
 *
 * This is the only react-pdf <Document> component cveeez 2.0 ships. Every CV/Portfolio
 * — every preset, every user customization — renders through here. No per-template
 * code paths, no special cases: the Document JSON drives everything.
 *
 * Layout handling:
 *   - single-column:        all blocks stack vertically.
 *   - sidebar-left:         narrow sidebar on visual left, main column on right.
 *   - sidebar-right:        narrow sidebar on visual right, main column on left.
 *   - two-column-equal:     50/50 split, block.column routes which side it lives on.
 *   - bilingual-side-by-side: 50/50 split rendering the SAME blocks once
 *     with languageOverride='ar' and once with languageOverride='en' so
 *     section titles align horizontally across both halves — GCC market
 *     value-prop (government + bilingual organizations want both
 *     languages on one page).
 *
 * In RTL documents the visual left/right swap automatically because directedStyle
 * flips the flex direction.
 *
 * `column: 'full'` blocks always render full-page-width and appear BEFORE the
 * column split (typical use: header banner spanning the page).
 */

import React from 'react';
import { Document as PDFDocument, Page, View, Text, Image, StyleSheet } from './primitives';
import type { Profile, Document, Block } from '../schema';
import { resolveTheme } from '../tokens';
import { registerPdfFonts } from './fonts';
import { renderBlock } from './blocks';
import { SectionWrapper } from './blocks/SectionWrapper';
import { resolveSectionTitle } from './blocks/section-titles';
import { directedStyle } from './direction';

// Font registration happens inside the component body (below) instead of at
// module-load time. The previous module-level call ran before window.location
// was available in some bundling paths, leaving react-pdf with relative URLs
// it couldn't resolve from its worker — the PDFDownloadLink button silently
// produced no download. Registering inside the component guarantees window
// exists by the time we resolve the font URLs.

interface CvDocumentProps {
  profile: Profile;
  document: Document;
  /**
   * Override the document's stored language at render time (used by the playground
   * to preview both languages from a single Document). Production callers should
   * leave this undefined and let document.language drive.
   */
  languageOverride?: 'ar' | 'en';
  /**
   * Phase 0 free-tier watermark. When true (default), renders a small footer
   * line on every page reading "Made with cveeez.net — upgrade for clean PDF".
   * Pro/Business users pass false. The watermark sits in the bottom margin and
   * does not overlap content.
   */
  showWatermark?: boolean;
  /**
   * ATS Mode — when true, visual-only renderings (skill bars/dots/donuts,
   * QR codes, decorative shapes) revert to their plain-text equivalents
   * so applicant tracking systems can extract the underlying data.
   * Toggle from the editor toolbar; default false (visual mode renders).
   */
  atsMode?: boolean;
}

function sortByOrder(blocks: Block[]): Block[] {
  return [...blocks].sort((a, b) => a.order - b.order);
}

// HARDCODED z-index for the design watermark (A3/A4). NEVER schema-controlled —
// this is half the paywall invariant: a template author can set the watermark's
// text/color/angle/opacity but can never raise its layer toward the free-tier
// badge's z-index:9999 (drawn separately, server-side, in wrapCvHtml). At 0 it
// sits under the content wrapper (z-index 1) and under the free-tier badge, so
// it can never hide content or the paywall mark.
const DESIGN_WATERMARK_Z = 0;

// Every section block does `profile.<collection>.length === 0` / `.map(...)`.
// Profiles persisted before a collection existed (Phase 21 added publications/
// courses/socialLinks) — or partial drafts from PDF import — can have those
// fields `undefined`. A single missing array makes the block throw
// "Cannot read properties of undefined (reading 'length')" *inside* react-pdf's
// reconciler, which aborts the entire PDF render (blank preview / failed
// download). Guarantee every iterated collection is an array here, once, so no
// block has to defend itself.
const PROFILE_COLLECTIONS = [
  'experiences', 'education', 'skills', 'languages', 'certifications',
  'projects', 'awards', 'volunteer', 'references', 'strengths', 'interests',
  'publications', 'courses', 'socialLinks',
] as const;

function normalizeProfile(profile: Profile): Profile {
  let patched: Profile | null = null;
  for (const key of PROFILE_COLLECTIONS) {
    if (!Array.isArray(profile[key])) {
      patched = patched ?? { ...profile };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (patched as any)[key] = [];
    }
  }
  return patched ?? profile;
}

function CvDocumentImpl({ profile: rawProfile, document, languageOverride, showWatermark = false, atsMode = false }: CvDocumentProps) {
  const profile = normalizeProfile(rawProfile);
  // Register fonts on first render. Guard against SSR — react-pdf is browser-only
  // here but Next bundle scans may still touch this module on the server.
  if (typeof window !== 'undefined') {
    registerPdfFonts();
  }

  // Resolve display language. 'bilingual' is a layout-level concept (side-by-side)
  // not yet implemented; for Phase 2 it falls back to 'ar'.
  const docLang = document.language === 'bilingual' ? 'ar' : document.language;
  const language: 'ar' | 'en' = languageOverride ?? docLang;

  // Bilingual side-by-side forces compact density at resolve time —
  // two languages share one A4 page so every saved millimeter matters.
  // We don't mutate the document.theme (the user's saved preference);
  // just override the density argument that flows into resolveTheme.
  const themeForResolve =
    document.layout === 'bilingual-side-by-side'
      ? { ...document.theme, density: 'compact' as const }
      : document.theme;
  const theme = resolveTheme(themeForResolve, document.layout, atsMode);
  const { colors, spacing } = theme;
  const fonts = theme.typography[language];

  // Header-shape decorations (wave/curve) place an absolute-positioned
  // band at top:0 of the Page. The decoration's reference frame is
  // Page's padding edge — so Page's own paddingTop changes where the
  // decoration begins. In the print pipeline (wrapCvHtml), Page's
  // paddingTop is forced to 0 to avoid double-spacing on top of the
  // 14mm @page margin; in the editor preview the paddingTop stays at
  // spacing.pageMarginTop. That mismatch is what caused the wave to
  // look correct in preview but overlap the name in the printed PDF.
  // Fix: when a header decoration is active, zero out Page paddingTop
  // unconditionally so preview + print share the same coordinate frame.
  // The content wrapper below adds its own paddingTop to clear the
  // decoration; with Page paddingTop=0 the math becomes invariant.
  // The bilingual side-by-side branch renders NO header decoration band (it maps
  // blocks straight into two-column rows), so it must NOT get paddingTop:0 — that
  // would push content flush against the top edge with no compensating margin.
  // Exclude it here (and mirror the exclusion in render-pdf's firstPageBleeds).
  const hasHeaderDecoration =
    !atsMode &&
    document.layout !== 'bilingual-side-by-side' &&
    !!themeForResolve.decorations?.headerShape &&
    themeForResolve.decorations.headerShape !== 'flat';

  // Page styles
  const pageStyles = StyleSheet.create({
    page: {
      fontFamily: fonts.body.pdf,
      backgroundColor: colors.background,
      color: colors.text,
      paddingTop: hasHeaderDecoration ? 0 : spacing.pageMarginTop,
      // Watermark needs ~14pt of breathing room at the bottom; the regular
      // page margin already accommodates that, but we bump it slightly when
      // active so content never collides with the line.
      paddingBottom: showWatermark
        ? spacing.pageMarginBottom + 8
        : spacing.pageMarginBottom,
      paddingLeft: spacing.pageMarginX,
      paddingRight: spacing.pageMarginX,
      fontSize: spacing.fontSize.body,
      lineHeight: spacing.lineHeight.body,
    },
    watermark: {
      position: 'absolute',
      bottom: 12,
      left: spacing.pageMarginX,
      right: spacing.pageMarginX,
      textAlign: 'center',
      fontSize: 7,
      color: colors.textMuted ?? '#9ca3af',
      opacity: 0.8,
    },
  });

  const watermarkText = language === 'ar'
    ? 'صُنع باستخدام cveeez.net · ترقّ للنسخة بدون علامة'
    : 'Made with cveeez.net · upgrade for clean PDF';

  // Visible, ordered blocks
  const visibleBlocks = sortByOrder(document.blocks.filter((b) => b.visible));

  // Split blocks by column
  const fullBlocks = visibleBlocks.filter((b) => b.column === 'full');
  const mainBlocks = visibleBlocks.filter((b) => b.column === 'main' || !b.column);
  const sidebarBlocks = visibleBlocks.filter((b) => b.column === 'sidebar');
  // 'extras' is the third column for the three-column layout. Other layouts
  // promote extras→sidebar so blocks authored for three-column don't vanish
  // when the admin switches.
  const extrasBlocks = visibleBlocks.filter((b) => b.column === 'extras');

  const layout = document.layout;
  // ATS MODE linearizes: every multi-column / grid / bilingual branch is
  // bypassed and the document renders through the single-column linear path
  // (which streams all blocks in document order, ignoring `column`). The
  // absolute-positioned multi-column sidebar is the single biggest ATS-parser
  // failure (content read out of order, or the whole sidebar dropped past page
  // 1 — the same clip that hurts the printed PDF), so ATS export forces one
  // clean column. Decoration neutralization already happened in resolveTheme.
  const isThreeColumn = !atsMode && layout === 'three-column';
  const isGrid4 = !atsMode && layout === 'grid-4';
  const isMultiColumn =
    !atsMode &&
    (layout === 'sidebar-left' ||
      layout === 'sidebar-right' ||
      layout === 'two-column-equal');
  const isBilingualSideBySide = !atsMode && layout === 'bilingual-side-by-side';

  // ── Header decoration (wave / curve) — shared by every layout branch ─
  // Computed up-front so single-column / multi-column / three-column /
  // grid-4 / bilingual all consume the same JSX + padding values. The
  // earlier version computed these only for the multi-column branch,
  // which meant a grid-4 (e.g. portfolio-grid + Creative mood) PDF
  // shipped without the wave/curve the admin had picked.
  const decoHeaderShape = theme.decorations.headerShape;
  const decoHeaderBand =
    theme.decorations.headerBandColor ||
    theme.decorations.sidebarFillColor ||
    colors.primary;
  const decoHeaderBandPosition = theme.decorations.headerBandPosition;
  const decoStartIsLeft = language !== 'ar';
  const DECORATION_HEIGHT = 110;
  const DECORATION_CONTENT_PADDING = 130;
  const headerDecorationJsx =
    decoHeaderShape && decoHeaderShape !== 'flat' ? (
      <View
        style={{
          position: 'absolute',
          top: 0,
          ...(decoHeaderBandPosition === 'partial-end'
            ? decoStartIsLeft
              ? { right: 0, width: '55%' }
              : { left: 0, width: '55%' }
            : decoHeaderBandPosition === 'partial-start'
              ? decoStartIsLeft
                ? { left: 0, width: '55%' }
                : { right: 0, width: '55%' }
              : { left: 0, right: 0 }),
          height: DECORATION_HEIGHT,
          zIndex: 0,
          overflow: 'hidden',
        }}
      >
        {decoHeaderShape === 'wave' ? (
          <View
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              height: DECORATION_HEIGHT,
            }}
          >
            <svg
              width="100%"
              height="100%"
              viewBox="0 0 800 110"
              preserveAspectRatio="none"
              xmlns="http://www.w3.org/2000/svg"
              style={{ display: 'block' }}
            >
              <path
                d="M 0 0 L 800 0 L 800 70 C 600 110, 200 110, 0 70 Z"
                fill={decoHeaderBand}
              />
            </svg>
          </View>
        ) : (
          <View
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              height: DECORATION_HEIGHT,
              backgroundColor: decoHeaderBand,
              borderBottomLeftRadius: 120,
              borderBottomRightRadius: 120,
            }}
          />
        )}
      </View>
    ) : null;
  const decoContentPaddingTop =
    decoHeaderShape && decoHeaderShape !== 'flat' ? DECORATION_CONTENT_PADDING : 0;

  // ── Side stripe — vertical accent strip on a page edge, shared by EVERY
  // layout (F30). It's a page-edge absolute element independent of the column
  // grid, so it must not be trapped in the multi-column branch (where it used
  // to live) — a single-column / three-column / grid-4 / bilingual template
  // that set a side stripe silently rendered none. Direction-aware: logical
  // 'start'/'end' map to right/left under RTL. Neutralized in ATS mode via
  // resolveTheme (decorations.sideStripe → undefined).
  const sideStripe = theme.decorations.sideStripe;
  const sideStripeJsx = sideStripe ? (
    <View
      style={{
        position: 'absolute',
        top: 0,
        bottom: 0,
        width: sideStripe.width,
        backgroundColor: sideStripe.color,
        ...(sideStripe.side === 'start'
          ? decoStartIsLeft
            ? { left: 0 }
            : { right: 0 }
          : decoStartIsLeft
            ? { right: 0 }
            : { left: 0 }),
        zIndex: 0,
      }}
    />
  ) : null;

  // ── Design watermark (A3/A4) — a diagonal page-spanning label (e.g.
  // "CONFIDENTIAL", a company name). Opacity is double-clamped ≤0.5
  // (resolvePageSettings) and the z-index is the hardcoded DESIGN_WATERMARK_Z
  // constant — never schema-controlled — so it can NEVER cover content or the
  // server-drawn free-tier badge. Text-only in this pass (imageUrl reserved).
  // Neutralized-friendly: it renders in every layout branch, under content.
  const designWm = theme.page.watermark;
  const designWatermarkJsx =
    designWm && designWm.text ? (
      <View
        // Print stylesheets (wrapCvHtml + PublicCvViewer @media print) target
        // this attribute to switch the overlay to position:fixed, which
        // Chromium repeats on EVERY printed page — absolute painted the label
        // once over the whole canvas and page breaks sliced it (F11). On
        // screen it stays absolute (fixed would stick while scrolling).
        data-cv-design-wm="true"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: DESIGN_WATERMARK_Z,
          opacity: designWm.opacity,
        }}
      >
        <Text
          style={{
            transform: `rotate(${designWm.angle}deg)`,
            fontSize: designWm.sizePt ?? 64,
            fontWeight: 700,
            color: designWm.color ?? colors.textMuted ?? '#9ca3af',
            textAlign: 'center',
          }}
        >
          {designWm.text}
        </Text>
      </View>
    ) : null;

  // ── Bilingual side-by-side ───────────────────────────────────────
  // Render the same block list TWICE — once in Arabic and once in
  // English — in two parallel columns, each block paired across the
  // halves so section titles align. The same Profile + Document drives
  // both sides; only languageOverride changes per cell. This is the
  // GCC market value-prop: one PDF, both languages, recruiter scans
  // both at once. Compact density is forced because two languages on
  // one A4 page need every saved millimeter to fit.
  if (isBilingualSideBySide) {
    const linear = sortByOrder(visibleBlocks);
    // The header renders once PER column → the same profile photo would print
    // TWICE (one bug the owner flagged). Pull the header out, hide its per-column
    // photo, and draw a SINGLE shared photo centered above both columns.
    const headerBlock = linear.find((b) => b.type === 'header');
    const bodyBlocks = linear.filter((b) => b.type !== 'header');

    // Shared photo geometry — mirrors HeaderBlock's circle/ring so the single
    // avatar matches the rest of the design.
    const bPhotoSize = 78;
    const bPhotoRadius =
      theme.decorations.photoShape === 'square'
        ? 0
        : theme.decorations.photoShape === 'rounded'
          ? 14
          : bPhotoSize / 2;

    // One aligned AR|EN row. `direction: 'ltr'` is set EXPLICITLY so the visual
    // order is DETERMINISTIC regardless of the surrounding UI/page direction:
    // the first child (Arabic) is always the visual LEFT column and English the
    // RIGHT — the arrangement the owner asked for. (The per-language text inside
    // each half still shapes RTL/LTR correctly via unicode-bidi:plaintext.)
    const pairRow = (
      arNode: React.ReactNode,
      enNode: React.ReactNode,
      key: string,
      marginBottom = 0,
    ) => (
      <View
        key={key}
        style={{
          flexDirection: 'row',
          direction: 'ltr',
          gap: 16,
          alignItems: 'flex-start',
          // The taller side determines this row's height — the shorter side
          // gets whitespace at the bottom. Intentional: we never truncate
          // content, even if one language is filled more thoroughly.
          marginBottom,
        }}
      >
        {/* Arabic half — visual LEFT */}
        <View
          style={{
            width: '50%',
            // A subtle vertical divider between the halves makes the bilingual
            // structure obvious at a glance — borrowed from how bilingual GCC
            // government documents are typeset.
            borderInlineEndWidth: 1,
            borderInlineEndColor: theme.colors.border,
            paddingInlineEnd: 8,
          }}
        >
          {arNode}
        </View>
        {/* English half — visual RIGHT */}
        <View style={{ width: '50%', paddingInlineStart: 8 }}>{enNode}</View>
      </View>
    );

    // ── Per-ITEM pairing (print pagination fix) ──────────────────────
    // Chromium print treats each flex pairRow as an ATOMIC break unit (same
    // behavior documented for the multi-column branch below). One row per
    // SECTION meant a long bilingual Experience section either pushed
    // wholesale to the next page (a huge blank hole on page 1) or clipped.
    // Splitting list sections into one pairRow PER ENTRY — with the section
    // title in its own small pairRow — keeps each row short enough to break
    // naturally across pages, while the AR|EN halves of every entry stay
    // horizontally aligned. Non-list blocks (summary, skills, gcc-info…)
    // stay one row each — they're short by construction.
    const BILINGUAL_ITEM_COLLECTIONS: Partial<Record<Block['type'], keyof Profile>> = {
      experience: 'experiences',
      education: 'education',
      certifications: 'certifications',
      projects: 'projects',
      awards: 'awards',
      volunteer: 'volunteer',
      publications: 'publications',
      courses: 'courses',
      references: 'references',
      strengths: 'strengths',
    };
    // Per-item renders wrap ONE entry in the block's own SectionWrapper;
    // zero its sectionGap so every item doesn't trail a full section gap —
    // the gap is restored once, on the last item's pairRow.
    const itemTheme = { ...theme, spacing: { ...theme.spacing, sectionGap: 0 } };

    const bodyRows: React.ReactNode[] = [];
    for (const block of bodyBlocks) {
      const collectionKey = BILINGUAL_ITEM_COLLECTIONS[block.type];
      const items = collectionKey ? (profile[collectionKey] as unknown[]) : null;
      if (!collectionKey || !Array.isArray(items) || items.length === 0) {
        bodyRows.push(
          pairRow(
            renderBlock({ profile, block, language: 'ar', theme, strict: true }),
            renderBlock({ profile, block, language: 'en', theme, strict: true }),
            block.id,
          ),
        );
        continue;
      }
      // Section title — its own small row (aligned AR|EN, breaks cheaply).
      const titleAr = resolveSectionTitle(block, 'ar');
      const titleEn = resolveSectionTitle(block, 'en');
      if (titleAr || titleEn) {
        bodyRows.push(
          pairRow(
            <SectionWrapper title={titleAr} language="ar" theme={theme} marginBottom={0} column={block.column}>
              {null}
            </SectionWrapper>,
            <SectionWrapper title={titleEn} language="en" theme={theme} marginBottom={0} column={block.column}>
              {null}
            </SectionWrapper>,
            `${block.id}-title`,
          ),
        );
      }
      // One pairRow per entry. showTitle:false keeps the per-item render from
      // repeating the section heading (the title row above owns it).
      const itemBlock: Block = { ...block, style: { ...block.style, showTitle: false } };
      items.forEach((item, idx) => {
        const itemProfile = { ...profile, [collectionKey]: [item] } as Profile;
        bodyRows.push(
          pairRow(
            renderBlock({ profile: itemProfile, block: itemBlock, language: 'ar', theme: itemTheme, strict: true }),
            renderBlock({ profile: itemProfile, block: itemBlock, language: 'en', theme: itemTheme, strict: true }),
            `${block.id}-item-${idx}`,
            idx === items.length - 1 ? spacing.sectionGap : 0,
          ),
        );
      });
    }

    return (
      <PDFDocument>
        <Page size={theme.page.sizeKey} style={pageStyles.page}>
          {sideStripeJsx}
          {designWatermarkJsx}
          {/* Content wrapper — relative + zIndex:1, same as every other layout
              branch. Without it the design watermark (and side stripe) painted
              OVER the bilingual text because the overlay and the content were
              stacked in DOM order inside the same positioned Page. */}
          <View style={{ position: 'relative', zIndex: 1 }}>
          {/* Single shared photo — centered above both language columns. */}
          {headerBlock && profile.photoUrl ? (
            <View style={{ alignItems: 'center', marginBottom: 8 }}>
              <Image
                src={profile.photoUrl}
                style={{
                  width: bPhotoSize,
                  height: bPhotoSize,
                  borderRadius: bPhotoRadius,
                  borderWidth: theme.decorations.photoRingWidth ?? 2,
                  borderColor: theme.decorations.photoRingColor || theme.colors.primary,
                }}
              />
            </View>
          ) : null}
          {/* Header row — photo suppressed in each half (single one above). */}
          {headerBlock
            ? pairRow(
                renderBlock({ profile, block: headerBlock, language: 'ar', theme, strict: true, hidePhoto: true }),
                renderBlock({ profile, block: headerBlock, language: 'en', theme, strict: true, hidePhoto: true }),
                headerBlock.id,
              )
            : null}
          {bodyRows}
          </View>
          {showWatermark && (
            <Text style={pageStyles.watermark} data-cv-wm="true" fixed>
              {watermarkText}
            </Text>
          )}
        </Page>
      </PDFDocument>
    );
  }

  // ── Three-column ─────────────────────────────────────────────────
  // Narrow sidebar (visual start) + main (center) + extras (visual end).
  // Geometry: 25% / 50% / 25%. baseRow stays 'row' — RTL flipping is
  // handled by directedStyle. Sidebar fill (decorations.sidebarFillColor)
  // colors BOTH the start sidebar AND the extras column for symmetry —
  // matches the visual idiom of three-column print CVs (Bulla, Aria).
  if (isThreeColumn) {
    const linearMain = sortByOrder(mainBlocks);
    const linearSidebar = sortByOrder(sidebarBlocks);
    const linearExtras = sortByOrder(extrasBlocks);
    const sidebarFillBg = theme.decorations.sidebarFillColor;
    const colGap = sidebarFillBg ? 0 : 14;
    const threeColStyles = StyleSheet.create({
      row: directedStyle(language, {
        flexDirection: 'row',
        gap: colGap,
        alignItems: 'stretch',
        ...(sidebarFillBg
          ? {
              marginInlineStart: -spacing.pageMarginX,
              marginInlineEnd: -spacing.pageMarginX,
            }
          : {}),
      }),
      side: {
        width: '25%',
        ...(sidebarFillBg ? { backgroundColor: sidebarFillBg, padding: 12 } : {}),
      },
      main: {
        width: '50%',
        ...(sidebarFillBg ? { padding: 12 } : {}),
      },
    });
    return (
      <PDFDocument>
        <Page size={theme.page.sizeKey} style={pageStyles.page}>
          {sideStripeJsx}
          {designWatermarkJsx}
          {/* Wave / curve decoration — same as the other branches. The
              three-column layout already supports sidebarFillColor; the
              wave/curve is a separate decoration that draws above all
              three columns. */}
          {headerDecorationJsx}
          <View style={{ position: 'relative', zIndex: 1, paddingTop: decoContentPaddingTop }}>
          {fullBlocks.map((block) => (
            <React.Fragment key={block.id}>
              {renderBlock({ profile, block, language, theme })}
            </React.Fragment>
          ))}
          <View style={threeColStyles.row}>
            <View style={threeColStyles.side}>
              {linearSidebar.map((block) => (
                <React.Fragment key={block.id}>
                  {renderBlock({ profile, block, language, theme })}
                </React.Fragment>
              ))}
            </View>
            <View style={threeColStyles.main}>
              {linearMain.map((block) => (
                <React.Fragment key={block.id}>
                  {renderBlock({ profile, block, language, theme })}
                </React.Fragment>
              ))}
            </View>
            <View style={threeColStyles.side}>
              {linearExtras.map((block) => (
                <React.Fragment key={block.id}>
                  {renderBlock({ profile, block, language, theme })}
                </React.Fragment>
              ))}
            </View>
          </View>
          </View>
          {showWatermark && (
            <Text style={pageStyles.watermark} data-cv-wm="true" fixed>
              {watermarkText}
            </Text>
          )}
        </Page>
      </PDFDocument>
    );
  }

  // ── Grid-4 ───────────────────────────────────────────────────────
  // 2×2 card grid below the full-width header. Each card is a single
  // block — typical recipe is header (full) + experience + projects +
  // skills + education in a 2×2 arrangement. Blocks beyond 4 wrap into
  // additional rows. Suited for portfolio-leaning CVs where the visual
  // structure says "here are four things to know about me." Block
  // column is ignored — order alone decides cell placement.
  if (isGrid4) {
    const cells = sortByOrder(visibleBlocks.filter((b) => b.column !== 'full'));
    return (
      <PDFDocument>
        <Page size={theme.page.sizeKey} style={pageStyles.page}>
          {sideStripeJsx}
          {designWatermarkJsx}
          {/* Wave / curve decoration — shared with the other branches. The
              earlier rev had it only in single-column and the multi-column
              branch, so a grid-4 template (e.g. portfolio-grid + Creative
              mood with headerShape:'curve') exported a flat-top PDF with
              the colored band stripped out. Adding it here AND wrapping
              the content in the matching padding keeps the grid layout
              consistent with the other modes. */}
          {headerDecorationJsx}
          <View
            style={{
              position: 'relative',
              zIndex: 1,
              paddingTop: decoContentPaddingTop,
            }}
          >
            {fullBlocks.map((block) => (
              <React.Fragment key={block.id}>
                {renderBlock({ profile, block, language, theme })}
              </React.Fragment>
            ))}
            <View
              style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                gap: 14,
                marginTop: 8,
              }}
            >
              {cells.map((block) => (
                <View
                  key={block.id}
                  style={{
                    // 50% width minus the half-gap on each side ≈ flexBasis 48%
                    flexBasis: '48%',
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    borderRadius: 6,
                    padding: 10,
                    backgroundColor: theme.colors.surface,
                  }}
                >
                  {renderBlock({ profile, block, language, theme })}
                </View>
              ))}
            </View>
          </View>
          {showWatermark && (
            <Text style={pageStyles.watermark} data-cv-wm="true" fixed>
              {watermarkText}
            </Text>
          )}
        </Page>
      </PDFDocument>
    );
  }

  // For single-column documents, route every non-'full' block through the main
  // stream in document order — column property is ignored.
  if (!isMultiColumn) {
    const linear = sortByOrder(visibleBlocks);
    return (
      <PDFDocument>
        <Page size={theme.page.sizeKey} style={pageStyles.page}>
          {sideStripeJsx}
          {designWatermarkJsx}
          {headerDecorationJsx}
          <View style={{ position: 'relative', zIndex: 1, paddingTop: decoContentPaddingTop }}>
            {linear.map((block) => (
              <React.Fragment key={block.id}>
                {renderBlock({ profile, block, language, theme })}
              </React.Fragment>
            ))}
          </View>
          {showWatermark && (
            <Text style={pageStyles.watermark} data-cv-wm="true" fixed>
              {watermarkText}
            </Text>
          )}
        </Page>
      </PDFDocument>
    );
  }

  // Multi-column geometry
  const isEqual = layout === 'two-column-equal';
  // Column ratio (A3/A4): theme.columnRatio (0.2–0.45, resolved+clamped) sets the
  // sidebar fraction; absent ⇒ the layout default (50% for two-column-equal,
  // 35% otherwise). mainPaddingForSidebar + the absolute sidebar width both read
  // sidebarPct, so the ratio flows through to the whole geometry from here.
  const ratioPct = theme.columnRatio != null ? Math.round(theme.columnRatio * 100) : null;
  const sidebarPct = ratioPct != null ? `${ratioPct}%` : isEqual ? '50%' : '35%';
  const columnGap = 18;

  // Sidebar background fill — explicit decoration overrides theme.surface.
  // When set, the sidebar column becomes a full-height colored panel with
  // some inner padding so the section content doesn't kiss the edges.
  const sidebarFill = theme.decorations.sidebarFillColor;
  // PRINT PAGINATION — neither flex nor CSS Grid paginate multi-column
  // layouts cleanly in Chromium PDF mode. Both treat the row as a
  // single atomic break point: the taller column dictates the page
  // break, and the shorter column's "extension" content gets pushed
  // to the next page as a unit. Result: empty rectangle on page 1
  // below the shorter column, content arrives on page 2.
  //
  // The reliable approach for printable multi-column resumes
  // (used by FlowCV / Resume.io's print stylesheets): position the
  // sidebar ABSOLUTELY with a fixed track on one edge, and let the
  // main column flow in NORMAL BLOCK FLOW with padding to clear the
  // sidebar's lane. Normal block flow paginates correctly — main
  // content breaks between sections naturally. The sidebar lives on
  // page 1 only; if it overflows, the rare edge case is content cut
  // (acceptable trade-off vs the much more common "page 1 wasted").
  //
  // For sidebar-left:   sidebar at left: 0,  main padded on left
  // For sidebar-right:  sidebar at right: 0, main padded on right
  // For two-column-equal: same pattern, just with 50/50 widths
  const isSidebarLeft = layout === 'sidebar-left';
  const sidebarCSSWidth = sidebarPct; // already '35%' or '50%'
  const mainPaddingForSidebar = `calc(${sidebarPct} + ${columnGap}pt)`;
  const colStyles = StyleSheet.create({
    columnsRow: {
      // Override View primitive's default display:flex back to block —
      // the inner grid is achieved via absolute + padding rather than
      // a flex/grid container that would block proper print pagination.
      ...({ display: 'block', position: 'relative' } as Record<string, string>),
      // When sidebar has its own fill, kill the page's horizontal padding
      // by stretching the row to the page edges via negative margin so the
      // sidebar panel reaches the page edge.
      ...(sidebarFill
        ? {
            marginInlineStart: -spacing.pageMarginX,
            marginInlineEnd: -spacing.pageMarginX,
          }
        : {}),
    },
    // Sidebar — absolute positioned on the appropriate edge.
    // Width matches the historical sidebarPct. Sidebar content lives
    // on page 1 only; the absolute positioning means it does NOT
    // displace main flow content — main is independently padded to
    // leave a track for the sidebar.
    sidebar: {
      ...({
        position: 'absolute',
        top: 0,
        [isSidebarLeft ? 'left' : 'right']: 0,
        width: sidebarCSSWidth,
      } as Record<string, string | number>),
      ...(sidebarFill
        ? {
            backgroundColor: sidebarFill,
            padding: 18,
          }
        : {}),
    },
    // Main — normal block flow, padded on one side to clear the
    // absolute sidebar. Because it's block flow, Chromium paginates
    // it correctly across pages.
    main: {
      ...({
        display: 'block',
        [isSidebarLeft ? 'paddingLeft' : 'paddingRight']:
          mainPaddingForSidebar,
      } as Record<string, string>),
      ...(sidebarFill
        ? ({
            // sidebarFill stretches the row to page-edges, so main needs
            // its own breathing room on top/bottom and the *non-sidebar*
            // horizontal side. The sidebar-clearing padding (paddingLeft
            // or paddingRight above) MUST be preserved — using a uniform
            // `padding: 18` here would overwrite it and cause the main
            // column text to flow *underneath* the absolute sidebar
            // (the long-summary-overlapping-education bug).
            paddingTop: 18,
            paddingBottom: 18,
            [isSidebarLeft ? 'paddingRight' : 'paddingLeft']: 18,
          } as Record<string, string | number>)
        : {}),
    },
  });

  return (
    <PDFDocument>
      <Page size={theme.page.sizeKey} style={pageStyles.page}>
        {sideStripeJsx}
          {designWatermarkJsx}
        {/* Wave / curve decoration — same JSX shared with the single-column
            branch. Drawn ABOVE every block (absolute, top:0) so the photo
            and name end up over a coloured band when the admin chose
            wave/curve. The content wrapper below adds enough paddingTop
            (DECORATION_CONTENT_PADDING) to clear the wave's tail. */}
        {headerDecorationJsx}
        {/* Wrap all visible content in a relative-positioned container with
            zIndex above the absolute decorations (wave/curve/side stripe).
            Without this the HeaderBlock renders behind the colored band
            because Page is the positioned ancestor and the decorations
            occupy the same top-of-page region as the header content.
            Setting paddingTop here gives the decoration its own breathing
            room when it's enabled, so the photo + name don't get covered. */}
        <View
          style={{
            position: 'relative',
            zIndex: 1,
            paddingTop: decoContentPaddingTop,
          }}
        >
        {/* Full-width blocks first (typically the header) */}
        {fullBlocks.map((block) => (
          <React.Fragment key={block.id}>
            {renderBlock({ profile, block, language, theme })}
          </React.Fragment>
        ))}

        {/* Then the column row (now a CSS grid for PDF print pagination
            — see colStyles.columnsRow comment for why flex was replaced). */}
        <View style={colStyles.columnsRow}>
          <View
            data-cv-sidebar="true"
            style={colStyles.sidebar}
          >
            {sortByOrder(sidebarBlocks).map((block) => (
              <React.Fragment key={block.id}>
                {renderBlock({ profile, block, language, theme })}
              </React.Fragment>
            ))}
          </View>
          <View style={colStyles.main}>
            {sortByOrder(mainBlocks).map((block) => (
              <React.Fragment key={block.id}>
                {renderBlock({ profile, block, language, theme })}
              </React.Fragment>
            ))}
          </View>
        </View>
        </View>

        {showWatermark && (
          <Text style={pageStyles.watermark} data-cv-wm="true" fixed>
            {watermarkText}
          </Text>
        )}
      </Page>
    </PDFDocument>
  );
}

// Memoized so re-renders of a parent that DIDN'T change profile/document/etc.
// (e.g. the editor preview adjusting its fit-to-width scale on resize) skip the
// full block-tree re-render. All consumers render <CvDocument/> as JSX, so memo
// is safe; the server PDF path renders once and is unaffected.
export const CvDocument = React.memo(CvDocumentImpl);
