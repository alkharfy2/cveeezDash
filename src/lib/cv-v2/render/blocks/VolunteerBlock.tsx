import React from 'react';
import { View, Text, StyleSheet } from '../primitives';
import type { Profile, Block } from '../../schema';
import type { ResolvedTheme } from '../../tokens';
import { pickBilingual, pickBilingualStrict, isBilingualEmpty } from '../../schema/bilingual';
import { SectionWrapper } from './SectionWrapper';
import { resolveSectionTitle } from './section-titles';
import { formatDateRange } from './date-utils';
import { itemRow, itemTitleStyle, itemSubtitleStyle, dateTextStyle, paragraphStyle } from './styles';

interface Props {
  profile: Profile;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  block: Block;
  strict?: boolean;
}

export function VolunteerBlock({ profile, language, theme, block, strict }: Props) {
  if (profile.volunteer.length === 0) return null;

  const pick = (t: Parameters<typeof pickBilingual>[0]) =>
    strict ? pickBilingualStrict(t, language) : pickBilingual(t, language);

  const title = resolveSectionTitle(block, language);

  const styles = StyleSheet.create({
    item: { marginBottom: theme.spacing.itemGap, breakInside: 'avoid' },
    row: itemRow(language),
    title: itemTitleStyle(theme, language),
    subtitle: itemSubtitleStyle(theme, language),
    date: dateTextStyle(theme, language),
    desc: { ...paragraphStyle(theme, language), marginTop: 2 },
  });

  return (
    <SectionWrapper title={title} language={language} theme={theme} column={block.column}>
      {profile.volunteer.map((v) => {
        const dateText = formatDateRange(v.startDate, v.endDate, false, language);
        return (
          <View key={v.id} style={styles.item}>
            <View style={styles.row}>
              <Text style={styles.title}>{pick(v.role)}</Text>
              {dateText ? <Text style={styles.date}>{dateText}</Text> : null}
            </View>
            <Text style={styles.subtitle}>{pick(v.organization)}</Text>
            {!isBilingualEmpty(v.description) ? (
              <Text style={styles.desc}>{pick(v.description)}</Text>
            ) : null}
          </View>
        );
      })}
    </SectionWrapper>
  );
}
