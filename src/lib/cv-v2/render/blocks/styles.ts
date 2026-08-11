/**
 * Shared style helpers for block components.
 *
 * Each block creates its own StyleSheet at render time (theme-token-derived), but
 * these helpers eliminate repeated style fragments.
 */

import type { CSSProperties } from 'react';
import type { Style } from '@react-pdf/types';
import type { ResolvedTheme } from '../../tokens';
import { directedStyle } from '../direction';

/**
 * Inline "Link"/"رابط" label rendered next to an item title (projects,
 * certifications, publications, courses — F18: their `url` field was collected
 * by the editor but never rendered). Small + regular weight so it reads as a
 * quiet affordance beside the bold title; color/underline come from the
 * InlineLink props at the call site.
 */
export function itemUrlLinkCss(theme: ResolvedTheme): CSSProperties {
  return { fontSize: `${theme.spacing.fontSize.small}pt`, fontWeight: 400 };
}

/** The localized visible text for an item-URL link. */
export function itemUrlLabel(language: 'ar' | 'en'): string {
  return language === 'ar' ? 'رابط' : 'Link';
}

/**
 * Standard "item row" — used by experience entries, education entries, etc.
 * A row with title on one side and date on the other, flipping for RTL.
 *
 * `gap` + `flexShrink: 1` on the title (applied where this row is consumed)
 * prevent the title and date from overlapping in narrow sidebars (35% column
 * width on the modern-two-column / eu-format presets). Without these, long
 * Arabic titles like "AWS Solutions Architect Associate" pile on top of the
 * date glyph.
 */
export function itemRow(language: 'ar' | 'en'): Style {
  return directedStyle(language, {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    marginBottom: 2,
    gap: 6,
  });
}

/**
 * Standard "title text" inside an item (job title, degree, project name, etc.).
 *
 * lineHeight is explicit (1.25) so the surrounding Page default of 1.5 doesn't
 * push the title visually into the next element below it.
 */
export function itemTitleStyle(theme: ResolvedTheme, language: 'ar' | 'en'): Style {
  const fonts = theme.typography[language];
  return {
    fontFamily: fonts.heading.pdf,
    fontWeight: 700,
    fontSize: theme.spacing.fontSize.h3,
    lineHeight: 1.25,
    color: theme.colors.text,
    // Allow the title to shrink and wrap when the row is narrow (sidebar
    // columns). Without flexShrink, react-pdf can't break the title and it
    // overlaps the date glyph.
    flexShrink: 1,
    ...directedStyle(language, { textAlign: 'left' }),
  };
}

/**
 * Subtle "subtitle" text — company name, institution, issuer, etc.
 */
export function itemSubtitleStyle(theme: ResolvedTheme, language: 'ar' | 'en'): Style {
  return {
    fontSize: theme.spacing.fontSize.body,
    lineHeight: 1.35,
    color: theme.colors.secondary,
    marginBottom: 2,
    fontFamily: theme.typography[language].body.pdf,
    ...directedStyle(language, { textAlign: 'left' }),
  };
}

/**
 * Date text — small, muted. Uses the document language's body font so Arabic-Indic
 * digits + Arabic month names render cleanly in Arabic documents, and Latin month
 * names + digits render in English documents. The date-utils module converts digits
 * to the appropriate script.
 */
export function dateTextStyle(theme: ResolvedTheme, language: 'ar' | 'en' = 'en'): Style {
  return {
    fontSize: theme.spacing.fontSize.small,
    lineHeight: 1.3,
    color: theme.colors.textMuted,
    fontFamily: theme.typography[language].body.pdf,
    // Don't let the date shrink — we'd rather wrap the title than truncate
    // the date.
    flexShrink: 0,
  };
}

/**
 * Body paragraph text — used for descriptions, summaries, etc.
 */
export function paragraphStyle(theme: ResolvedTheme, language: 'ar' | 'en'): Style {
  return {
    fontSize: theme.spacing.fontSize.body,
    lineHeight: theme.spacing.lineHeight.body,
    color: theme.colors.text,
    ...directedStyle(language, { textAlign: 'left' }),
  };
}

/**
 * Bullet item style — bullet point + indented text.
 */
export function bulletItemStyle(theme: ResolvedTheme, language: 'ar' | 'en'): Style {
  return directedStyle(language, {
    flexDirection: 'row',
    marginBottom: theme.spacing.bulletGap,
    paddingLeft: 12,
    paddingRight: 0,
  });
}

/**
 * Shared bullet-dot style — picks color/shape from theme.decorations,
 * falls back to colors.accent + classic round dot. Used by every block
 * that renders a bullet list (Experience, Projects, Strengths,
 * Volunteer…) so customizing the decoration in one place reflows them
 * all consistently.
 */
export function bulletDotStyle(theme: ResolvedTheme): Style {
  const shape = theme.decorations.bulletShape;
  const color = theme.decorations.bulletColor || theme.colors.accent;
  if (shape === 'dash') {
    return {
      width: 6,
      height: 1.5,
      borderRadius: 0,
      backgroundColor: color,
      marginTop: theme.spacing.fontSize.body * 0.5,
      marginHorizontal: 6,
    };
  }
  if (shape === 'square') {
    return {
      width: 3,
      height: 3,
      borderRadius: 0,
      backgroundColor: color,
      marginTop: theme.spacing.fontSize.body * 0.45,
      marginHorizontal: 6,
    };
  }
  // 'disc' (default)
  return {
    width: 3,
    height: 3,
    borderRadius: 1.5,
    backgroundColor: color,
    marginTop: theme.spacing.fontSize.body * 0.45,
    marginHorizontal: 6,
  };
}
