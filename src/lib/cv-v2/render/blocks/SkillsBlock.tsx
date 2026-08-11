/**
 * SkillsBlock — renders the user's skills in one of four modes:
 *
 *   'text'   — pills (default, ATS-safest)
 *   'bars'   — horizontal progress bar per skill (0-100% from skill.level)
 *   'dots'   — 5-dot rating per skill (●●●●○ for 4/5)
 *   'donut'  — small SVG donut showing percent
 *
 * Mode is read from block.style.skillRenderMode. When theme.atsMode is
 * true ANY visual mode reverts to 'text' so ATS parsers can extract the
 * underlying skill names — the toolbar's ATS Mode toggle drives this.
 *
 * SkillLevel enum → percentage mapping (used by bars/dots/donut):
 *   beginner=25, intermediate=50, advanced=75, expert=95, none=60 (neutral)
 */

import React from 'react';
import { View, Text, StyleSheet } from '../primitives';
import type { Profile, Block, SkillLevel } from '../../schema';
import type { ResolvedTheme } from '../../tokens';
import { pickBilingual, pickBilingualStrict } from '../../schema/bilingual';
import { SectionWrapper } from './SectionWrapper';
import { resolveSectionTitle } from './section-titles';
import { toArabicIndic } from './date-utils';
import { directedStyle } from '../direction';

interface Props {
  profile: Profile;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  block: Block;
  strict?: boolean;
}

/** SkillLevel → 0-100 percent. 'none' = neutral middle (60). */
function levelToPct(level: SkillLevel): number {
  switch (level) {
    case 'beginner': return 25;
    case 'intermediate': return 50;
    case 'advanced': return 75;
    case 'expert': return 95;
    default: return 60;
  }
}

/** 5-dot rating (rounded from percent). */
function levelToDots(level: SkillLevel): number {
  const pct = levelToPct(level);
  return Math.max(1, Math.min(5, Math.round(pct / 20)));
}

export function SkillsBlock({ profile, language, theme, block, strict }: Props) {
  if (profile.skills.length === 0) return null;

  const pick = (t: Parameters<typeof pickBilingual>[0]) =>
    strict ? pickBilingualStrict(t, language) : pickBilingual(t, language);

  const title = resolveSectionTitle(block, language);

  // Honor block-level mode; force 'text' when ATS Mode is on so parsers
  // can read the skill names without visual primitives breaking parsing.
  // Default is now 'dots' so the level is visible — users can pick 'text'
  // from the Skills editor toggle to hide it.
  const mode = theme.atsMode ? 'text' : block.style.skillRenderMode || 'dots';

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
      borderRadius: 12,
      borderWidth: 1,
      borderColor: theme.colors.border,
      maxWidth: '100%',
    },
    pillText: {
      fontSize: theme.spacing.fontSize.small,
      color: theme.colors.primary,
      fontFamily: theme.typography[language].body.pdf,
      // Wrap (not nowrap) so a long single skill name stays inside a narrow
      // sidebar lane instead of overflowing off the page. <Text> already
      // defaults to unicode-bidi:plaintext, so mixed AR/Latin still orders right.
      whiteSpace: 'normal',
      wordBreak: 'break-word',
    },
    // ── bars mode ──
    barsList: { flexDirection: 'column', gap: 8 },
    barRow: directedStyle(language, {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    }),
    barLabel: {
      fontSize: theme.spacing.fontSize.small,
      color: theme.colors.text,
      fontFamily: theme.typography[language].body.pdf,
      minWidth: 80,
      flexShrink: 0,
    },
    barTrack: {
      flex: 1,
      height: 4,
      borderRadius: 2,
      backgroundColor: theme.colors.border,
    },
    // ── dots mode ──
    dotsList: { flexDirection: 'column', gap: 4 },
    dotsRow: directedStyle(language, {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    }),
    dotsLabel: {
      fontSize: theme.spacing.fontSize.small,
      color: theme.colors.text,
      fontFamily: theme.typography[language].body.pdf,
      flex: 1,
    },
    dotsGroup: directedStyle(language, {
      flexDirection: 'row',
      gap: 3,
      flexShrink: 0,
    }),
    dot: {
      width: 7,
      height: 7,
      borderRadius: 3.5,
    },
    // ── donut mode ──
    donutGrid: directedStyle(language, {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 12,
    }),
    donutItem: {
      flexDirection: 'column',
      alignItems: 'center',
      gap: 3,
      width: 70,
    },
    donutLabel: {
      fontSize: theme.spacing.fontSize.small,
      color: theme.colors.text,
      fontFamily: theme.typography[language].body.pdf,
      textAlign: 'center',
    },
  });

  // Helper: render a 5-dot rating row
  const renderDots = (filled: number) => (
    <View style={styles.dotsGroup}>
      {[1, 2, 3, 4, 5].map((i) => (
        <View
          key={i}
          style={{
            ...styles.dot,
            backgroundColor: i <= filled ? theme.colors.primary : theme.colors.border,
          }}
        />
      ))}
    </View>
  );

  return (
    <SectionWrapper title={title} language={language} theme={theme} column={block.column}>
      {mode === 'text' && (
        <View style={styles.container}>
          {profile.skills.map((skill) => (
            <View key={skill.id} style={styles.pill}>
              <Text style={styles.pillText}>{pick(skill.name)}</Text>
            </View>
          ))}
        </View>
      )}

      {mode === 'bars' && (
        <View style={styles.barsList}>
          {profile.skills.map((skill) => {
            // 'none' = the user chose not to rate this skill → show the name
            // only, no gauge (true per-skill omission while levels stay on).
            if (skill.level === 'none') {
              return (
                <View key={skill.id} style={styles.barRow}>
                  <Text style={styles.barLabel}>{pick(skill.name)}</Text>
                </View>
              );
            }
            const pct = levelToPct(skill.level);
            return (
              <View key={skill.id} style={styles.barRow}>
                <Text style={styles.barLabel}>{pick(skill.name)}</Text>
                <View style={styles.barTrack}>
                  <View
                    style={{
                      height: 4,
                      width: `${pct}%`,
                      borderRadius: 2,
                      backgroundColor: theme.colors.primary,
                    }}
                  />
                </View>
              </View>
            );
          })}
        </View>
      )}

      {mode === 'dots' && (
        <View style={styles.dotsList}>
          {profile.skills.map((skill) => (
            <View key={skill.id} style={styles.dotsRow}>
              <Text style={styles.dotsLabel}>{pick(skill.name)}</Text>
              {skill.level !== 'none' && renderDots(levelToDots(skill.level))}
            </View>
          ))}
        </View>
      )}

      {mode === 'donut' && (
        <View style={styles.donutGrid}>
          {profile.skills.map((skill) => {
            // 'none' = unrated → show the name only, no donut.
            if (skill.level === 'none') {
              return (
                <View key={skill.id} style={styles.donutItem}>
                  <Text style={styles.donutLabel}>{pick(skill.name)}</Text>
                </View>
              );
            }
            const pct = levelToPct(skill.level);
            // SVG donut — 16-radius circle stroked along its circumference
            // (~100.5px). dasharray = "filled, total" reveals only the
            // filled portion. Rotated -90deg so the fill starts at 12 o'clock.
            const circumference = 2 * Math.PI * 16;
            const filled = (pct / 100) * circumference;
            return (
              <View key={skill.id} style={styles.donutItem}>
                <svg width="40" height="40" viewBox="0 0 40 40" style={{ display: 'block' }}>
                  <circle cx="20" cy="20" r="16" fill="none" stroke={theme.colors.border} strokeWidth="4" />
                  <circle
                    cx="20"
                    cy="20"
                    r="16"
                    fill="none"
                    stroke={theme.colors.primary}
                    strokeWidth="4"
                    strokeDasharray={`${filled} ${circumference}`}
                    strokeDashoffset="0"
                    transform="rotate(-90 20 20)"
                    strokeLinecap="round"
                  />
                  <text
                    x="20"
                    y="22"
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="700"
                    fill={theme.colors.primary}
                  >
                    {language === 'ar' ? toArabicIndic(String(pct)) : pct}%
                  </text>
                </svg>
                <Text style={styles.donutLabel}>{pick(skill.name)}</Text>
              </View>
            );
          })}
        </View>
      )}
    </SectionWrapper>
  );
}
