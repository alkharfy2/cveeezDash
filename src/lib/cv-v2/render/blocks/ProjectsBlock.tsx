import React from 'react';
import { View, Text, StyleSheet, InlineLink, toHref } from '../primitives';
import type { Profile, Block } from '../../schema';
import type { ResolvedTheme } from '../../tokens';
import { pickBilingual, pickBilingualStrict, isBilingualEmpty } from '../../schema/bilingual';
import { SectionWrapper } from './SectionWrapper';
import { resolveSectionTitle } from './section-titles';
import { formatMonthYear } from './date-utils';
import { itemRow, itemTitleStyle, dateTextStyle, paragraphStyle, itemUrlLinkCss, itemUrlLabel } from './styles';
import { directedStyle } from '../direction';

interface Props {
  profile: Profile;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  block: Block;
  strict?: boolean;
}

export function ProjectsBlock({ profile, language, theme, block, strict }: Props) {
  if (profile.projects.length === 0) return null;

  const pick = (t: Parameters<typeof pickBilingual>[0]) =>
    strict ? pickBilingualStrict(t, language) : pickBilingual(t, language);

  const title = resolveSectionTitle(block, language);

  const styles = StyleSheet.create({
    item: { marginBottom: theme.spacing.itemGap, breakInside: 'avoid' },
    row: itemRow(language),
    title: itemTitleStyle(theme, language),
    date: dateTextStyle(theme, language),
    desc: { ...paragraphStyle(theme, language), marginTop: 2 },
    techRow: directedStyle(language, {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 4,
      marginTop: 4,
    }),
    techPill: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      backgroundColor: theme.colors.surface,
      borderRadius: 3,
    },
    techText: {
      fontSize: theme.spacing.fontSize.small,
      color: theme.colors.accent,
      fontFamily: theme.typography.en.body.pdf,
    },
  });

  return (
    <SectionWrapper title={title} language={language} theme={theme} column={block.column}>
      {profile.projects.map((p) => (
        <View key={p.id} style={styles.item}>
          <View style={styles.row}>
            <Text style={styles.title}>
              {pick(p.name)}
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
          {!isBilingualEmpty(p.description) ? (
            <Text style={styles.desc}>{pick(p.description)}</Text>
          ) : null}
          {p.technologies.length > 0 ? (
            <View style={styles.techRow}>
              {p.technologies.map((t, ti) => (
                <View key={`${ti}-${t}`} style={styles.techPill}>
                  <Text style={styles.techText}>{t}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>
      ))}
    </SectionWrapper>
  );
}
