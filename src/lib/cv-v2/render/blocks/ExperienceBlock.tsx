/**
 * ExperienceBlock — work experience entries with title, company, dates, bullets.
 */

import React from 'react';
import { View, Text, StyleSheet } from '../primitives';
import type { Profile, Block } from '../../schema';
import type { ResolvedTheme } from '../../tokens';
import { pickBilingual, pickBilingualStrict } from '../../schema/bilingual';
import { SectionWrapper } from './SectionWrapper';
import { resolveSectionTitle } from './section-titles';
import { formatDateRange, formatTenure } from './date-utils';
import { itemRow, itemTitleStyle, itemSubtitleStyle, dateTextStyle, bulletItemStyle, bulletDotStyle } from './styles';
import { directedStyle } from '../direction';

interface Props {
  profile: Profile;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  block: Block;
  strict?: boolean;
}

export function ExperienceBlock({ profile, language, theme, block, strict }: Props) {
  if (profile.experiences.length === 0) return null;

  // In bilingual side-by-side, pick ONLY the requested language (no fallback)
  // so an empty side doesn't mirror the other column.
  const pick = (t: Parameters<typeof pickBilingual>[0]) =>
    strict ? pickBilingualStrict(t, language) : pickBilingual(t, language);

  const title = resolveSectionTitle(block, language);

  const styles = StyleSheet.create({
    item: { marginBottom: theme.spacing.itemGap, breakInside: 'avoid' },
    row: itemRow(language),
    title: itemTitleStyle(theme, language),
    subtitle: itemSubtitleStyle(theme, language),
    date: dateTextStyle(theme, language),
    bullet: bulletItemStyle(theme, language),
    bulletDot: bulletDotStyle(theme),
    bulletText: {
      flex: 1,
      fontSize: theme.spacing.fontSize.body,
      lineHeight: theme.spacing.lineHeight.body,
      color: theme.colors.text,
      ...directedStyle(language, { textAlign: 'left' }),
    },
  });

  return (
    <SectionWrapper title={title} language={language} theme={theme} column={block.column}>
      {profile.experiences.map((exp) => {
        const jobTitle = pick(exp.jobTitle);
        const company = pick(exp.company);
        const location = pick(exp.location);
        const dateText = formatDateRange(exp.startDate, exp.endDate, exp.isCurrent, language);
        // Tenure duration — "Mar 2020 – Present (4 yrs 3 mos)". Localized per
        // side in bilingual side-by-side because `language` is the per-column
        // language here (same as the date range itself). Empty when the dates
        // don't parse, so the line falls back to the bare range unchanged.
        const tenure = formatTenure(exp.startDate, exp.endDate, exp.isCurrent, language);
        const dateLine = dateText && tenure ? `${dateText} (${tenure})` : dateText;
        const subtitleLine = [company, location].filter(Boolean).join(' • ');

        return (
          <View key={exp.id} style={styles.item}>
            <View style={styles.row}>
              <Text style={styles.title}>{jobTitle}</Text>
              <Text style={styles.date}>{dateLine}</Text>
            </View>
            {subtitleLine ? <Text style={styles.subtitle}>{subtitleLine}</Text> : null}
            {(exp.responsibilities || []).map((r, i) => (
              <View key={i} style={styles.bullet}>
                <View style={styles.bulletDot} />
                <Text style={styles.bulletText}>{pick(r)}</Text>
              </View>
            ))}
          </View>
        );
      })}
    </SectionWrapper>
  );
}
