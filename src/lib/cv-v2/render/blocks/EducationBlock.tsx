/**
 * EducationBlock — degrees, institutions, fields of study.
 */

import React from 'react';
import { View, Text, StyleSheet } from '../primitives';
import type { Profile, Block } from '../../schema';
import type { ResolvedTheme } from '../../tokens';
import { pickBilingual, pickBilingualStrict, isBilingualEmpty } from '../../schema/bilingual';
import { SectionWrapper } from './SectionWrapper';
import { resolveSectionTitle } from './section-titles';
import { formatDateRange, toArabicIndic } from './date-utils';
import { itemRow, itemTitleStyle, itemSubtitleStyle, dateTextStyle } from './styles';
import { directedStyle } from '../direction';

interface Props {
  profile: Profile;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  block: Block;
  strict?: boolean;
}

export function EducationBlock({ profile, language, theme, block, strict }: Props) {
  if (profile.education.length === 0) return null;

  const pick = (t: Parameters<typeof pickBilingual>[0]) =>
    strict ? pickBilingualStrict(t, language) : pickBilingual(t, language);

  const title = resolveSectionTitle(block, language);

  const styles = StyleSheet.create({
    item: { marginBottom: theme.spacing.itemGap, breakInside: 'avoid' },
    row: itemRow(language),
    title: itemTitleStyle(theme, language),
    subtitle: itemSubtitleStyle(theme, language),
    date: dateTextStyle(theme, language),
    detail: {
      fontSize: theme.spacing.fontSize.small,
      color: theme.colors.textMuted,
      marginTop: 2,
      // GPA/description are free user text on a forced-LTR canvas — align to the
      // document side so Arabic sits flush-right like the degree title.
      ...directedStyle(language, { textAlign: 'left' }),
    },
  });

  return (
    <SectionWrapper title={title} language={language} theme={theme} column={block.column}>
      {profile.education.map((edu) => {
        const degree = pick(edu.degree);
        const institution = pick(edu.institution);
        const field = pick(edu.fieldOfStudy);
        const dateText = formatDateRange(edu.startDate, edu.endDate, false, language);
        // Smart-join: only show the "—" separator when BOTH sides exist.
        // Previously a missing degree produced "— Field of Study", which
        // looked like an obvious rendering bug to the reader.
        const titleLine = degree && field
          ? `${degree} — ${field}`
          : (degree || field);

        return (
          <View key={edu.id} style={styles.item}>
            <View style={styles.row}>
              <Text style={styles.title}>{titleLine}</Text>
              {dateText ? <Text style={styles.date}>{dateText}</Text> : null}
            </View>
            {institution ? <Text style={styles.subtitle}>{institution}</Text> : null}
            {edu.gpa ? (
              <Text style={styles.detail}>
                {language === 'ar' ? `المعدل: ${toArabicIndic(edu.gpa)}` : `GPA: ${edu.gpa}`}
              </Text>
            ) : null}
            {!isBilingualEmpty(edu.description) ? (
              <Text style={styles.detail}>{pick(edu.description)}</Text>
            ) : null}
          </View>
        );
      })}
    </SectionWrapper>
  );
}
