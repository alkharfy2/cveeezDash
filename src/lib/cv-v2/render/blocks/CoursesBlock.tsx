import React from 'react';
import { View, Text, StyleSheet, InlineLink, toHref } from '../primitives';
import type { Profile, Block } from '../../schema';
import type { ResolvedTheme } from '../../tokens';
import { pickBilingual, pickBilingualStrict, isBilingualEmpty } from '../../schema/bilingual';
import { SectionWrapper } from './SectionWrapper';
import { resolveSectionTitle } from './section-titles';
import { formatMonthYear } from './date-utils';
import { itemRow, itemTitleStyle, itemSubtitleStyle, dateTextStyle, itemUrlLinkCss, itemUrlLabel } from './styles';

interface Props {
  profile: Profile;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  block: Block;
  strict?: boolean;
}

export function CoursesBlock({ profile, language, theme, block, strict }: Props) {
  if (profile.courses.length === 0) return null;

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
      {profile.courses.map((c) => (
        <View key={c.id} style={styles.item}>
          <View style={styles.row}>
            <Text style={styles.title}>
              {pick(c.name)}
              {c.url ? (
                <InlineLink
                  href={toHref(c.url)}
                  color={theme.colors.link}
                  underline
                  style={itemUrlLinkCss(theme)}
                >
                  {' ' + itemUrlLabel(language)}
                </InlineLink>
              ) : null}
            </Text>
            {c.date ? <Text style={styles.date}>{formatMonthYear(c.date, language)}</Text> : null}
          </View>
          {!isBilingualEmpty(c.provider) ? (
            <Text style={styles.subtitle}>{pick(c.provider)}</Text>
          ) : null}
        </View>
      ))}
    </SectionWrapper>
  );
}
