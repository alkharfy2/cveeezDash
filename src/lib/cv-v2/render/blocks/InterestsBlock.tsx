import React from 'react';
import { View, Text, StyleSheet } from '../primitives';
import type { Profile, Block } from '../../schema';
import type { ResolvedTheme } from '../../tokens';
import { pickBilingual, pickBilingualStrict } from '../../schema/bilingual';
import { SectionWrapper } from './SectionWrapper';
import { resolveSectionTitle } from './section-titles';
import { directedStyle } from '../direction';

interface Props {
  profile: Profile;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  block: Block;
  strict?: boolean;
}

export function InterestsBlock({ profile, language, theme, block, strict }: Props) {
  if (profile.interests.length === 0) return null;

  const pick = (t: Parameters<typeof pickBilingual>[0]) =>
    strict ? pickBilingualStrict(t, language) : pickBilingual(t, language);

  const title = resolveSectionTitle(block, language);

  const styles = StyleSheet.create({
    container: directedStyle(language, {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
    }),
    pill: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      backgroundColor: theme.colors.surface,
      borderRadius: 3,
      maxWidth: '100%',
    },
    text: {
      fontSize: theme.spacing.fontSize.small,
      color: theme.colors.textMuted,
      fontFamily: theme.typography[language].body.pdf,
      // Wrap a long interest inside the lane instead of overflowing. <Text>
      // defaults to unicode-bidi:plaintext so mixed AR/Latin still orders right.
      whiteSpace: 'normal',
      wordBreak: 'break-word',
    },
  });

  return (
    <SectionWrapper title={title} language={language} theme={theme} column={block.column}>
      <View style={styles.container}>
        {profile.interests.map((interest, i) => (
          <View key={i} style={styles.pill}>
            <Text style={styles.text}>{pick(interest)}</Text>
          </View>
        ))}
      </View>
    </SectionWrapper>
  );
}
