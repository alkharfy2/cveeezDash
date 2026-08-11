/**
 * GCCInfoBlock — Saudi/Gulf personal info as a first-class CV section.
 *
 * cveeez's positioning differentiator: nationality, visa status, Hijri DOB,
 * marital status, Saudization category — all formal employer requirements in
 * Saudi Arabia and the Gulf that other Arabic CV builders treat as buried
 * "optional details". Here it's a block users explicitly add.
 *
 * Renders as a two-column key/value grid for readability.
 */

import React from 'react';
import { View, Text, StyleSheet } from '../primitives';
import type { Profile, Block } from '../../schema';
import type { ResolvedTheme } from '../../tokens';
import { pickBilingual, pickBilingualStrict, isBilingualEmpty } from '../../schema/bilingual';
import { SectionWrapper } from './SectionWrapper';
import { resolveSectionTitle } from './section-titles';
import { directedStyle } from '../direction';
import { toArabicIndic } from './date-utils';

interface Props {
  profile: Profile;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  block: Block;
  strict?: boolean;
}

const VISA_LABELS = {
  ar: {
    citizen: 'مواطن',
    resident: 'مقيم',
    visit: 'زيارة',
    'work-visa': 'تأشيرة عمل',
    none: '',
  },
  en: {
    citizen: 'Citizen',
    resident: 'Resident',
    visit: 'Visit',
    'work-visa': 'Work Visa',
    none: '',
  },
};

const MARITAL_LABELS = {
  ar: { single: 'أعزب', married: 'متزوج', none: '' },
  en: { single: 'Single', married: 'Married', none: '' },
};

const SAUD_LABELS = {
  ar: { saudi: 'سعودي', gulf: 'خليجي', expat: 'أجنبي', none: '' },
  en: { saudi: 'Saudi', gulf: 'Gulf National', expat: 'Expat', none: '' },
};

const FIELD_LABELS = {
  ar: {
    nationality: 'الجنسية',
    visa: 'حالة الإقامة',
    hijriDob: 'تاريخ الميلاد (هجري)',
    gregDob: 'تاريخ الميلاد (ميلادي)',
    marital: 'الحالة الاجتماعية',
    saud: 'التصنيف',
  },
  en: {
    nationality: 'Nationality',
    visa: 'Visa Status',
    hijriDob: 'DOB (Hijri)',
    gregDob: 'DOB (Gregorian)',
    marital: 'Marital Status',
    saud: 'Category',
  },
};

export function GCCInfoBlock({ profile, language, theme, block, strict }: Props) {
  const g = profile.gcc;
  const labels = FIELD_LABELS[language];

  const pick = (t: Parameters<typeof pickBilingual>[0]) =>
    strict ? pickBilingualStrict(t, language) : pickBilingual(t, language);

  const rows: Array<{ label: string; value: string; latin?: boolean }> = [];
  if (!isBilingualEmpty(g.nationality)) {
    rows.push({ label: labels.nationality, value: pick(g.nationality) });
  }
  if (g.visaStatus !== 'none') {
    rows.push({ label: labels.visa, value: VISA_LABELS[language][g.visaStatus] });
  }
  if (g.hijriDateOfBirth) {
    // Localize digits + use the Arabic font for Arabic CVs (was forced-Latin with
    // Latin digits, which looked out of place in an otherwise-Arabic CV).
    rows.push({ label: labels.hijriDob, value: language === 'ar' ? toArabicIndic(g.hijriDateOfBirth) : g.hijriDateOfBirth, latin: language !== 'ar' });
  }
  if (g.gregorianDateOfBirth) {
    rows.push({ label: labels.gregDob, value: language === 'ar' ? toArabicIndic(g.gregorianDateOfBirth) : g.gregorianDateOfBirth, latin: language !== 'ar' });
  }
  if (g.maritalStatus !== 'none') {
    rows.push({ label: labels.marital, value: MARITAL_LABELS[language][g.maritalStatus] });
  }
  if (g.saudizationCategory !== 'none') {
    rows.push({ label: labels.saud, value: SAUD_LABELS[language][g.saudizationCategory] });
  }

  if (rows.length === 0) return null;

  const title = resolveSectionTitle(block, language);

  // In narrow sidebar columns (~35% page width on modern-two-column /
  // eu-format presets) a two-column grid leaves only ~30pt per row, which
  // forces label and value to overlap. Stack the rows vertically and keep
  // label on a separate line above the value so nothing collides.
  const styles = StyleSheet.create({
    grid: {
      gap: 6,
    },
    row: {
      ...directedStyle(language, { flexDirection: 'row' }),
      gap: 6,
      flexWrap: 'wrap',
    },
    label: {
      fontSize: theme.spacing.fontSize.small,
      color: theme.colors.textMuted,
      fontFamily: theme.typography[language].body.pdf,
      flexShrink: 0,
    },
    value: {
      fontSize: theme.spacing.fontSize.body,
      color: theme.colors.text,
      fontFamily: theme.typography[language].body.pdf,
      flexShrink: 1,
    },
    valueLatin: {
      fontSize: theme.spacing.fontSize.body,
      color: theme.colors.text,
      fontFamily: theme.typography.en.body.pdf,
      flexShrink: 1,
    },
  });

  return (
    <SectionWrapper title={title} language={language} theme={theme} column={block.column}>
      <View style={styles.grid}>
        {rows.map((r, i) => (
          <View key={i} style={styles.row}>
            <Text style={styles.label}>{r.label}:</Text>
            <Text style={r.latin ? styles.valueLatin : styles.value}>{r.value}</Text>
          </View>
        ))}
      </View>
    </SectionWrapper>
  );
}
