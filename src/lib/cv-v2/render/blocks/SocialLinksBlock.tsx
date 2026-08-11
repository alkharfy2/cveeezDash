import React from 'react';
import { View, Text, StyleSheet, InlineLink, toHref } from '../primitives';
import type { Profile, Block } from '../../schema';
import type { ResolvedTheme } from '../../tokens';
import { pickBilingual, pickBilingualStrict } from '../../schema/bilingual';
import { SectionWrapper } from './SectionWrapper';
import { resolveSectionTitle } from './section-titles';

interface Props {
  profile: Profile;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  block: Block;
  strict?: boolean;
}

export function SocialLinksBlock({ profile, language, theme, block, strict }: Props) {
  if (profile.socialLinks.length === 0) return null;

  const pick = (t: Parameters<typeof pickBilingual>[0]) =>
    strict ? pickBilingualStrict(t, language) : pickBilingual(t, language);

  const title = resolveSectionTitle(block, language);

  const styles = StyleSheet.create({
    item: {
      marginBottom: theme.spacing.itemGap / 2,
      flexDirection: language === 'ar' ? 'row-reverse' : 'row',
      gap: 4,
    },
    label: {
      fontSize: theme.spacing.fontSize.body,
      color: theme.colors.text,
      fontFamily: theme.typography[language].body.pdf,
      fontWeight: 600,
    },
    handleOrUrl: {
      fontSize: theme.spacing.fontSize.body,
      color: theme.colors.link,
      fontFamily: theme.typography.en.body.pdf,
    },
  });

  return (
    <SectionWrapper title={title} language={language} theme={theme} column={block.column}>
      {profile.socialLinks.map((s) => {
        // Show "{label}: {handle or url}" — prefer the prettier handle if present.
        const value = s.handle || s.url;
        // Only style it as a hyperlink (underline) when there's an actual URL —
        // a handle-only entry (no URL) stays plain link-colored text, not a
        // fake-clickable underlined link. The Text already carries the link color.
        const href = toHref(s.url);
        return (
          <View key={s.id} style={styles.item}>
            <Text style={styles.label}>{pick(s.label)}:</Text>
            <Text style={styles.handleOrUrl}>
              {/* Anchor makes the printed PDF clickable; visible text unchanged.
                  href comes from the URL field even when the handle is displayed. */}
              <InlineLink href={href} color={href ? theme.colors.link : undefined} underline={Boolean(href)}>{value}</InlineLink>
            </Text>
          </View>
        );
      })}
    </SectionWrapper>
  );
}
