/**
 * PortfolioLinkBlock — the link between a Document and the user's portfolio page.
 *
 * cveeez's unique moat: CV + Portfolio share one Profile. This block renders a
 * call-to-action box pointing at the user's portfolio URL — no other Arabic CV
 * builder ships portfolios, so no other CV builder can show this block.
 *
 * Phase 1: simple URL display. Phase 4 will pull live data (project count,
 * recent updates) from the linked portfolio.
 */

import React from 'react';
import { View, Text, StyleSheet, InlineLink, toHref } from '../primitives';
import type { Profile, Block } from '../../schema';
import type { ResolvedTheme } from '../../tokens';
import { SectionWrapper } from './SectionWrapper';
import { resolveSectionTitle } from './section-titles';
import { directedStyle } from '../direction';

interface Props {
  profile: Profile;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  block: Block;
}

export function PortfolioLinkBlock({ profile, language, theme, block }: Props) {
  // Prefer the dedicated portfolio link; fall back to the Header's website /
  // github so existing CVs that relied on those still render.
  const portfolioUrl = profile.contact.portfolio || profile.contact.website || profile.contact.github;
  if (!portfolioUrl) return null;

  const title = resolveSectionTitle(block, language);

  const cta = {
    ar: 'تصفح أعمالي الكاملة على:',
    en: 'View my full work at:',
  }[language];

  const styles = StyleSheet.create({
    box: {
      padding: 10,
      backgroundColor: theme.colors.surface,
      borderRadius: 4,
      borderWidth: 1,
      borderColor: theme.colors.accent,
      ...directedStyle(language, { flexDirection: 'row', alignItems: 'center', gap: 10 }),
    },
    label: {
      fontSize: theme.spacing.fontSize.body,
      color: theme.colors.textMuted,
      fontFamily: theme.typography[language].body.pdf,
    },
    url: {
      fontFamily: theme.typography.en.heading.pdf,
      fontSize: theme.spacing.fontSize.h3,
      fontWeight: 700,
      color: theme.colors.link,
    },
  });

  return (
    <SectionWrapper title={title} language={language} theme={theme} column={block.column}>
      <View style={styles.box}>
        <Text style={styles.label}>{cta}</Text>
        <Text style={styles.url}>
          {(() => {
            const href = toHref(portfolioUrl);
            return (
              <InlineLink href={href} color={href ? theme.colors.link : undefined} underline={Boolean(href)}>
                {portfolioUrl}
              </InlineLink>
            );
          })()}
        </Text>
      </View>
    </SectionWrapper>
  );
}
