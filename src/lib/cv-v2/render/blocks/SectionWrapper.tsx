/**
 * SectionWrapper — consistent section title + container for every block.
 *
 * Every block (except header/spacer/divider) renders inside this wrapper. It draws
 * the section title with theme-token-driven typography + a divider underline, then
 * yields children. Centralising this prevents the 12-template "every section
 * looks slightly different" drift.
 *
 * Title style is driven by `theme.decorations.sectionTitleStyle`:
 *   - 'underline' (default) — historical look, thin border under the title
 *   - 'dot-line'             — small accent dot + thin colored line, used by
 *                              designed templates that want a hint of decoration
 *                              without a heavy bar
 *   - 'pill'                 — title sits inside a rounded background pill,
 *                              ideal for sidebar columns; can extend outward
 *                              into the main column via `sectionTitleExtendOutward`
 *   - 'bar'                  — heavy vertical bar next to the title
 */

import React from 'react';
import { View, Text, StyleSheet } from '../primitives';
import type { ResolvedTheme } from '../../tokens';
import { directedStyle, resolveAlign } from '../direction';

interface SectionWrapperProps {
  title: string;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  marginTop?: number;
  marginBottom?: number;
  /**
   * Which column this section lives in. Lets the wrapper pick the right
   * decoration style — e.g., the reference design wants 'pill' for the
   * sidebar but 'dot-line' for the main column. Defaults to 'main' for
   * single-column layouts and blocks that don't specify.
   */
  // 'extras' renders the same as 'sidebar' — both are narrow side columns.
  column?: 'main' | 'sidebar' | 'full' | 'extras';
  /** Logical text alignment for the section title (A2). Passed by blocks whose
   *  style.align is set; resolved to a physical value per language. */
  align?: 'start' | 'center' | 'end';
  children: React.ReactNode;
}

export function SectionWrapper({
  title,
  language,
  theme,
  marginTop,
  marginBottom,
  column,
  align,
  children,
}: SectionWrapperProps) {
  // Layout lives on the resolved theme — CvDocument passes the document's
  // layout into resolveTheme() so blocks downstream don't have to thread
  // it through. Pill outward-extension needs it.
  const layout = theme.layout;
  const { colors, spacing, decorations } = theme;
  const fonts = theme.typography[language];

  const isLatin = language === 'en';
  // Both 'sidebar' and 'extras' are narrow side columns — share the same
  // section-title decoration so a three-column layout reads as a single
  // visual idiom.
  const isSideColumn = column === 'sidebar' || column === 'extras';
  const style = isSideColumn
    ? decorations.sectionTitleStyleSidebar
    : decorations.sectionTitleStyle;
  const pillBg = decorations.sectionTitleBgColor || colors.accent;
  const dotColor = decorations.sectionTitleBgColor || colors.accent;

  const titleAlign = resolveAlign(language, align);
  const baseTitle = {
    fontFamily: fonts.heading.pdf,
    fontSize: spacing.fontSize.h2,
    fontWeight: 700 as const,
    lineHeight: 1.2,
    color: colors.primary,
    textTransform: (isLatin ? 'uppercase' : 'none') as 'uppercase' | 'none',
    letterSpacing: isLatin ? 0.5 : 0,
    ...directedStyle(language, { textAlign: 'left' as const }),
    ...(titleAlign ? { textAlign: titleAlign } : {}),
  };

  const styles = StyleSheet.create({
    section: {
      marginTop: marginTop ?? 0,
      marginBottom: marginBottom ?? spacing.sectionGap,
      // Each section is a flex item (its parent is a flex column). In
      // Chromium PDF print mode, flex items can default to a hostile
      // break-inside behavior — if a section is taller than the page
      // remainder, the whole section moves to the next page (wasting
      // page 1 space below). Explicit "auto" lets the section split
      // between its inner items (each entry still has its own
      // break-inside:avoid so individual experience/education rows
      // don't get cut mid-bullet). breakInside isn't in the Style type
      // but the HTML primitives pass it through (PASSTHROUGH in
      // style-to-css.ts) — the cast bypasses the type-check.
      ...({ breakInside: 'auto' } as Record<string, string>),
    },
    // ── 'underline' (default historical look) ──
    // All title rows carry breakAfter:'avoid' (never strand a heading at the
    // bottom of a page — its first item must come along) AND breakInside:'avoid'
    // (never slice the heading itself across the page break). These inline
    // declarations win over the `[data-cv-page] > div…{break-inside:auto}`
    // flex-container fix in cv-html.ts, which only needs to relax the OUTER
    // section containers — a ~20pt heading row is safe to keep atomic.
    titleRowUnderline: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: spacing.itemGap,
      paddingBottom: 5,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      breakAfter: 'avoid',
      breakInside: 'avoid',
    },
    titleUnderline: baseTitle,
    // ── 'dot-line' — small accent dot + thin colored line ──
    titleRowDotLine: {
      flexDirection: 'column',
      marginBottom: spacing.itemGap,
      breakAfter: 'avoid',
      breakInside: 'avoid',
    },
    titleDotLine: {
      ...baseTitle,
      color: colors.primary,
    },
    dotLineUnder: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      marginTop: 2,
    },
    dotLineDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: dotColor,
    },
    dotLineLine: {
      flex: 1,
      height: 1,
      backgroundColor: dotColor,
      opacity: 0.6,
    },
    // ── 'pill' — rounded background tab ──
    titleRowPill: {
      marginBottom: spacing.itemGap,
      breakAfter: 'avoid',
      breakInside: 'avoid',
      // Extend pill outward into the main column when we're rendering a
      // sidebar section. Direction depends on BOTH:
      //   - layout: sidebar-right ⇒ sidebar is on visual right, pill extends LEFT
      //             sidebar-left  ⇒ sidebar is on visual left,  pill extends RIGHT
      //   - language RTL flips both axes
      //
      // After working it out: in any RTL doc, "right" CSS side is the visual
      // START. So pill extending leftward in LTR = pill extending rightward
      // in RTL. The layout choice picks which physical side is "outward"
      // from the sidebar; the language flips the CSS property name.
      ...(decorations.sectionTitleExtendOutward && isSideColumn && layout
        ? extendPillStyle(layout)
        : {}),
    },
    titlePillBg: {
      // The canvas is forced LTR with manual mirroring (see cv-html.ts), so
      // Arabic gets the physical mirror by hand: pill hugs the visual RIGHT
      // edge (flex-end) and the big "tab" radii swap to the LEFT side —
      // previously the pill sat flex-start with LTR radii even for Arabic.
      alignSelf: language === 'ar' ? 'flex-end' : 'flex-start',
      backgroundColor: pillBg,
      paddingHorizontal: 12,
      paddingVertical: 5,
      ...(language === 'ar'
        ? {
            borderTopLeftRadius: 16,
            borderBottomLeftRadius: 16,
            borderTopRightRadius: 4,
            borderBottomRightRadius: 4,
          }
        : {
            borderTopRightRadius: 16,
            borderBottomRightRadius: 16,
            borderTopLeftRadius: 4,
            borderBottomLeftRadius: 4,
          }),
    },
    titlePill: {
      ...baseTitle,
      color: '#ffffff',
      fontSize: Math.round(spacing.fontSize.h2 * 0.9),
    },
    // ── 'bar' — heavy left-side vertical bar next to the title ──
    titleRowBar: {
      flexDirection: 'row',
      alignItems: 'stretch',
      marginBottom: spacing.itemGap,
      breakAfter: 'avoid',
      breakInside: 'avoid',
    },
    titleBarBar: {
      width: 4,
      backgroundColor: pillBg,
      // Canvas is force-set to dir=ltr, so marginEnd (→ marginInlineEnd) always
      // resolves to the physical right. Pick a physical side from language so
      // the 8pt gap stays BETWEEN the bar and the title in both directions.
      ...(language === 'ar' ? { marginLeft: 8 } : { marginRight: 8 }),
    },
    titleBar: baseTitle,
    // ── 'full-bar' — full-width dark band with light text inside ──
    titleRowFullBar: {
      backgroundColor: pillBg,
      paddingHorizontal: 12,
      paddingVertical: 6,
      marginBottom: spacing.itemGap,
      breakAfter: 'avoid',
      breakInside: 'avoid',
    },
    titleFullBar: {
      ...baseTitle,
      color: '#ffffff',
      fontSize: Math.round(spacing.fontSize.h2 * 0.95),
    },
    // ── 'plain' — heading text only, no decoration ──
    titleRowPlain: {
      marginBottom: spacing.itemGap,
      breakAfter: 'avoid',
      breakInside: 'avoid',
    },
    titlePlain: baseTitle,
  });

  let titleNode: React.ReactNode = null;
  if (title) {
    if (style === 'pill') {
      titleNode = (
        <View style={styles.titleRowPill}>
          <View style={styles.titlePillBg}>
            <Text style={styles.titlePill}>{title}</Text>
          </View>
        </View>
      );
    } else if (style === 'dot-line') {
      titleNode = (
        <View style={styles.titleRowDotLine}>
          <Text style={styles.titleDotLine}>{title}</Text>
          <View style={directedStyle(language, styles.dotLineUnder)}>
            <View style={styles.dotLineDot} />
            <View style={styles.dotLineLine} />
          </View>
        </View>
      );
    } else if (style === 'bar') {
      titleNode = (
        <View style={directedStyle(language, styles.titleRowBar)}>
          <View style={styles.titleBarBar} />
          <Text style={styles.titleBar}>{title}</Text>
        </View>
      );
    } else if (style === 'full-bar') {
      titleNode = (
        <View style={styles.titleRowFullBar}>
          <Text style={styles.titleFullBar}>{title}</Text>
        </View>
      );
    } else if (style === 'plain') {
      titleNode = (
        <View style={styles.titleRowPlain}>
          <Text style={styles.titlePlain}>{title}</Text>
        </View>
      );
    } else {
      // default 'underline'
      titleNode = (
        <View style={directedStyle(language, styles.titleRowUnderline)}>
          <Text style={styles.titleUnderline}>{title}</Text>
        </View>
      );
    }
  }

  return (
    <View style={styles.section}>
      {titleNode}
      {children}
    </View>
  );
}

/**
 * Negative margin to pull a sidebar-section pill outward into the main
 * column. The outward side depends on the layout (which physical edge of
 * the sidebar borders the main column) and the document language (RTL
 * vs LTR flips the CSS property).
 *
 *   sidebar-right + LTR  → sidebar on visual right; outward edge is LEFT
 *   sidebar-right + RTL  → sidebar on visual right; outward edge is LEFT
 *                          (RTL doesn't move the sidebar — the column
 *                          row direction flips so 'right' column is
 *                          still right, just first in the document
 *                          source). Outward CSS property = `right`
 *                          because RTL flips physical → logical.
 *   sidebar-left  + LTR  → sidebar on visual left;  outward edge is RIGHT
 *   sidebar-left  + RTL  → sidebar on visual left;  outward edge is LEFT
 *
 * After the dust settles: in LTR, sidebar-right ⇒ marginLeft, sidebar-left
 * ⇒ marginRight. In RTL the named properties flip the other way around.
 */
function extendPillStyle(
  layout: ResolvedTheme['layout'],
): { marginLeft?: number; marginRight?: number } {
  // No "outward" direction in these layouts — every block sits in its column.
  if (
    layout === 'two-column-equal' ||
    layout === 'single-column' ||
    layout === 'bilingual-side-by-side' ||
    layout === 'three-column' ||
    layout === 'grid-4'
  ) {
    return {};
  }
  const sidebarOnRight = layout === 'sidebar-right';
  // outwardSide = which physical edge of the sidebar borders the main column.
  // The CV canvas is force-set dir=ltr (cv-html.ts / LivePreview) and the sidebar
  // is pinned by a PHYSICAL side, so marginLeft/marginRight are physical for BOTH
  // languages — no RTL re-flip. The old ar branch double-flipped and pushed the
  // Arabic pill OFF the page edge (e.g. creative-modern sidebar-right).
  const outwardSide: 'left' | 'right' = sidebarOnRight ? 'left' : 'right';
  return outwardSide === 'left' ? { marginLeft: -16 } : { marginRight: -16 };
}
