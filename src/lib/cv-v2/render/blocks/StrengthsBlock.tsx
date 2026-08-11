/**
 * StrengthsBlock — Enhancv-style "top strengths with metrics".
 *
 * Phase 3 rewrite: structurally identical to AwardsBlock (which is proven to
 * render in Arabic). The strength's `title` maps to award's `name`, `metric` to
 * award's `date`, `description` to award's `issuer`. Same shared styles
 * (itemRow, itemTitleStyle, itemSubtitleStyle, dateTextStyle).
 */

import React from 'react';
import { View, Text, StyleSheet } from '../primitives';
import type { Profile, Block } from '../../schema';
import type { ResolvedTheme } from '../../tokens';
import { pickBilingual, pickBilingualStrict, isBilingualEmpty } from '../../schema/bilingual';
import { SectionWrapper } from './SectionWrapper';
import { resolveSectionTitle } from './section-titles';
import { itemRow, itemTitleStyle, itemSubtitleStyle, dateTextStyle } from './styles';

interface Props {
  profile: Profile;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  block: Block;
  strict?: boolean;
}

export function StrengthsBlock({ profile, language, theme, block, strict }: Props) {
  if (profile.strengths.length === 0) return null;

  const pick = (t: Parameters<typeof pickBilingual>[0]) =>
    strict ? pickBilingualStrict(t, language) : pickBilingual(t, language);

  const title = resolveSectionTitle(block, language);

  const styles = StyleSheet.create({
    item: { marginBottom: theme.spacing.itemGap, breakInside: 'avoid' },
    row: itemRow(language),
    title: itemTitleStyle(theme, language),
    subtitle: itemSubtitleStyle(theme, language),
    metric: { ...dateTextStyle(theme, language), color: theme.colors.accent, fontWeight: 700 },
  });

  return (
    <SectionWrapper title={title} language={language} theme={theme} column={block.column}>
      {profile.strengths.map((s) => (
        <View key={s.id} style={styles.item}>
          <View style={styles.row}>
            <Text style={styles.title}>{pick(s.title)}</Text>
            {s.metric ? <Text style={styles.metric}>{s.metric}</Text> : null}
          </View>
          {!isBilingualEmpty(s.description) ? (
            <Text style={styles.subtitle}>{pick(s.description)}</Text>
          ) : null}
        </View>
      ))}
    </SectionWrapper>
  );
}
