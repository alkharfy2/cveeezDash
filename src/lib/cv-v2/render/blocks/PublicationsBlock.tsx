import React from 'react';
import { View, Text, StyleSheet, InlineLink, toHref } from '../primitives';
import type { Profile, Block } from '../../schema';
import type { ResolvedTheme } from '../../tokens';
import { pickBilingual, pickBilingualStrict, isBilingualEmpty } from '../../schema/bilingual';
import { SectionWrapper } from './SectionWrapper';
import { resolveSectionTitle } from './section-titles';
import { itemRow, itemTitleStyle, itemSubtitleStyle, dateTextStyle, itemUrlLinkCss, itemUrlLabel } from './styles';
import { formatMonthYear } from './date-utils';

interface Props {
  profile: Profile;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  block: Block;
  strict?: boolean;
}

export function PublicationsBlock({ profile, language, theme, block, strict }: Props) {
  if (profile.publications.length === 0) return null;

  const pick = (t: Parameters<typeof pickBilingual>[0]) =>
    strict ? pickBilingualStrict(t, language) : pickBilingual(t, language);

  const title = resolveSectionTitle(block, language);

  const styles = StyleSheet.create({
    item: { marginBottom: theme.spacing.itemGap, breakInside: 'avoid' },
    row: itemRow(language),
    title: itemTitleStyle(theme, language),
    subtitle: itemSubtitleStyle(theme, language),
    date: dateTextStyle(theme, language),
    coAuthors: {
      ...itemSubtitleStyle(theme, language),
      fontStyle: 'italic' as const,
    },
  });

  return (
    <SectionWrapper title={title} language={language} theme={theme} column={block.column}>
      {profile.publications.map((p) => (
        <View key={p.id} style={styles.item}>
          <View style={styles.row}>
            <Text style={styles.title}>
              {pick(p.title)}
              {p.url ? (
                <InlineLink
                  href={toHref(p.url)}
                  color={theme.colors.link}
                  underline
                  style={itemUrlLinkCss(theme)}
                >
                  {' ' + itemUrlLabel(language)}
                </InlineLink>
              ) : null}
            </Text>
            {p.date ? <Text style={styles.date}>{formatMonthYear(p.date, language)}</Text> : null}
          </View>
          {!isBilingualEmpty(p.venue) ? (
            <Text style={styles.subtitle}>{pick(p.venue)}</Text>
          ) : null}
          {p.coAuthors ? <Text style={styles.coAuthors}>{p.coAuthors}</Text> : null}
        </View>
      ))}
    </SectionWrapper>
  );
}
