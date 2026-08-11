import React from 'react';
import { View, Text, StyleSheet } from '../primitives';
import type { Profile, Block } from '../../schema';
import type { ResolvedTheme } from '../../tokens';
import { pickBilingual, pickBilingualStrict, isBilingualEmpty } from '../../schema/bilingual';
import { SectionWrapper } from './SectionWrapper';
import { resolveSectionTitle } from './section-titles';
import { formatMonthYear } from './date-utils';
import { itemRow, itemTitleStyle, itemSubtitleStyle, dateTextStyle } from './styles';

interface Props {
  profile: Profile;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  block: Block;
  strict?: boolean;
}

export function AwardsBlock({ profile, language, theme, block, strict }: Props) {
  if (profile.awards.length === 0) return null;

  const pick = (t: Parameters<typeof pickBilingual>[0]) =>
    strict ? pickBilingualStrict(t, language) : pickBilingual(t, language);

  const title = resolveSectionTitle(block, language);

  const styles = StyleSheet.create({
    item: { marginBottom: theme.spacing.itemGap, breakInside: 'avoid' },
    row: itemRow(language),
    title: itemTitleStyle(theme, language),
    subtitle: itemSubtitleStyle(theme, language),
    date: dateTextStyle(theme, language),
  });

  return (
    <SectionWrapper title={title} language={language} theme={theme} column={block.column}>
      {profile.awards.map((a) => (
        <View key={a.id} style={styles.item}>
          <View style={styles.row}>
            <Text style={styles.title}>{pick(a.name)}</Text>
            {a.date ? <Text style={styles.date}>{formatMonthYear(a.date, language)}</Text> : null}
          </View>
          {!isBilingualEmpty(a.issuer) ? (
            <Text style={styles.subtitle}>{pick(a.issuer)}</Text>
          ) : null}
        </View>
      ))}
    </SectionWrapper>
  );
}
