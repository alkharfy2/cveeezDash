/**
 * SummaryBlock — short professional paragraph.
 */

import React from 'react';
import { Text } from '../primitives';
import type { Profile, Block } from '../../schema';
import type { ResolvedTheme } from '../../tokens';
import { pickBilingual, pickBilingualStrict, isBilingualEmpty } from '../../schema/bilingual';
import { SectionWrapper } from './SectionWrapper';
import { resolveSectionTitle } from './section-titles';
import { paragraphStyle } from './styles';
import { resolveAlign } from '../direction';

interface SummaryBlockProps {
  profile: Profile;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  block: Block;
  strict?: boolean;
}

export function SummaryBlock({ profile, language, theme, block, strict }: SummaryBlockProps) {
  if (isBilingualEmpty(profile.summary)) return null;
  // In strict (bilingual side-by-side) mode, gate on THIS language only so a
  // summary filled in just one language doesn't render an orphaned title with an
  // empty body in the other column.
  if (strict && !pickBilingualStrict(profile.summary, language).trim()) return null;

  const title = resolveSectionTitle(block, language);
  const bodyAlign = resolveAlign(language, block.style.align);

  return (
    <SectionWrapper title={title} language={language} theme={theme} column={block.column} align={block.style.align}>
      <Text style={{ ...paragraphStyle(theme, language), ...(bodyAlign ? { textAlign: bodyAlign } : {}) }}>
        {strict ? pickBilingualStrict(profile.summary, language) : pickBilingual(profile.summary, language)}
      </Text>
    </SectionWrapper>
  );
}
