/**
 * Layout-only blocks — no Profile data dependency. These are presentation primitives
 * that users insert between content blocks (e.g. extra whitespace, horizontal rule,
 * free-form paragraph).
 */

import React from 'react';
import { View, Text } from '../primitives';
import type { Block } from '../../schema';
import type { ResolvedTheme } from '../../tokens';
import { pickBilingual, pickBilingualStrict } from '../../schema/bilingual';
import { directedStyle, resolveAlign } from '../direction';
import { SectionWrapper } from './SectionWrapper';
import { resolveSectionTitle } from './section-titles';

interface BaseProps {
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  block: Block;
  strict?: boolean;
}

/**
 * Free-form bilingual paragraph block.
 *
 * If the user gives the block a title (block.style.customTitle), it renders as
 * a REAL titled section — same heading + divider as every other section (e.g.
 * a custom "الاهتمامات" section) — via SectionWrapper. With no title it stays a
 * bare floating paragraph (the historical behavior), so existing custom-text
 * blocks are untouched.
 */
export function CustomTextBlock({ language, theme, block, strict }: BaseProps) {
  // Same fallback rule as every other bilingual field: requested language,
  // else the other side — a custom block written Arabic-only must not VANISH
  // from the English PDF (the old `?? ''` did exactly that). The bilingual
  // side-by-side layout passes strict=true and keeps the no-fallback contract.
  const content = strict
    ? pickBilingualStrict(block.customContent, language)
    : pickBilingual(block.customContent, language);
  if (!content) return null;
  const align = resolveAlign(language, block.style.align);
  const paragraph = (
    <Text
      style={{
        fontSize: theme.spacing.fontSize.body,
        lineHeight: theme.spacing.lineHeight.body,
        color: theme.colors.text,
        fontFamily: theme.typography[language].body.pdf,
        ...directedStyle(language, { textAlign: 'left' }),
        ...(align ? { textAlign: align } : {}),
      }}
    >
      {content}
    </Text>
  );

  // resolveSectionTitle returns the customTitle when set (custom-text has no
  // default label), '' otherwise — SectionWrapper draws no heading for ''.
  const title = resolveSectionTitle(block, language);
  if (title) {
    return (
      <SectionWrapper
        title={title}
        language={language}
        theme={theme}
        column={block.column}
        align={block.style.align}
      >
        {paragraph}
      </SectionWrapper>
    );
  }

  return <View style={{ marginBottom: theme.spacing.sectionGap }}>{paragraph}</View>;
}

/** Empty vertical space — height controlled by block.style.marginBottom. */
export function SpacerBlock({ theme, block }: BaseProps) {
  return <View style={{ height: block.style.marginBottom ?? theme.spacing.sectionGap }} />;
}

/** Horizontal divider line. */
export function DividerBlock({ theme }: BaseProps) {
  return (
    <View
      style={{
        marginTop: theme.spacing.itemGap,
        marginBottom: theme.spacing.itemGap,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      }}
    />
  );
}
