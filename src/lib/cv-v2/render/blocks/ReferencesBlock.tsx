import React from 'react';
import { View, Text, StyleSheet } from '../primitives';
import type { Profile, Block } from '../../schema';
import type { ResolvedTheme } from '../../tokens';
import { pickBilingual, pickBilingualStrict, isBilingualEmpty } from '../../schema/bilingual';
import { SectionWrapper } from './SectionWrapper';
import { resolveSectionTitle } from './section-titles';
import { itemTitleStyle, itemSubtitleStyle } from './styles';
import { directedStyle } from '../direction';

interface Props {
  profile: Profile;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  block: Block;
  strict?: boolean;
}

export function ReferencesBlock({ profile, language, theme, block, strict }: Props) {
  if (profile.references.length === 0) return null;

  const pick = (t: Parameters<typeof pickBilingual>[0]) =>
    strict ? pickBilingualStrict(t, language) : pickBilingual(t, language);

  const title = resolveSectionTitle(block, language);

  const styles = StyleSheet.create({
    grid: directedStyle(language, {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 12,
    }),
    card: {
      width: '48%',
      padding: 8,
      backgroundColor: theme.colors.surface,
      borderRadius: 3,
      // The PDF canvas is force-set to dir=ltr for every language, so use a
      // physical border side chosen from language to keep the accent bar on
      // the reading-START edge (right in Arabic, left in English).
      ...(language === 'ar'
        ? { borderRightWidth: 2, borderRightColor: theme.colors.accent }
        : { borderLeftWidth: 2, borderLeftColor: theme.colors.accent }),
    },
    name: itemTitleStyle(theme, language),
    sub: itemSubtitleStyle(theme, language),
    contact: {
      fontSize: theme.spacing.fontSize.small,
      color: theme.colors.textMuted,
      fontFamily: theme.typography.en.body.pdf,
    },
  });

  return (
    <SectionWrapper title={title} language={language} theme={theme} column={block.column}>
      <View style={styles.grid}>
        {profile.references.map((r) => (
          <View key={r.id} style={styles.card}>
            <Text style={styles.name}>{pick(r.name)}</Text>
            <Text style={styles.sub}>{pick(r.title)}</Text>
            {!isBilingualEmpty(r.company) ? (
              <Text style={styles.sub}>{pick(r.company)}</Text>
            ) : null}
            {r.email ? <Text style={styles.contact}>{r.email}</Text> : null}
            {r.phone ? <Text style={styles.contact}>{r.phone}</Text> : null}
          </View>
        ))}
      </View>
    </SectionWrapper>
  );
}
