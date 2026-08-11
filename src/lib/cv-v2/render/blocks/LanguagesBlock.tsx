/**
 * LanguagesBlock — language name + proficiency level, with 4 render
 * modes (same enum as SkillsBlock):
 *
 *   'text'   — two-column grid: "Language    Proficiency" (default)
 *   'bars'   — horizontal progress bar per language
 *   'dots'   — 5-dot rating per language
 *   'donut'  — small SVG donut showing percent
 *
 * Mode read from block.style.skillRenderMode. ATS Mode forces 'text'.
 *
 * Languages store proficiency as free-form bilingual text ("Native",
 * "إجادة تامة", "Intermediate"…). For visual modes we map common
 * proficiency labels (case-insensitive substring) to a percent. Unknown
 * labels get 70% (neutral middle). Add new keywords here as the user
 * base grows; the fallback keeps the visual non-broken.
 */

import React from 'react';
import { View, Text, StyleSheet } from '../primitives';
import type { Profile, Block } from '../../schema';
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

/**
 * Free-form proficiency label → 0-100 percent. Checks both languages
 * of the bilingual proficiency string. Unknown = 70 (visible but not
 * full, so the user sees the bar isn't empty).
 */
function proficiencyToPct(prof: { ar?: string; en?: string }): number {
  const haystack = `${prof.ar || ''} ${prof.en || ''}`.toLowerCase();
  if (/(native|mother|tongue|ام|أم|أصلي|اصلي)/.test(haystack)) return 100;
  if (/(fluent|بطلاقة|طلاقة|إجادة|اجادة|متقن)/.test(haystack)) return 92;
  if (/(advanced|متقدم|متقدّم)/.test(haystack)) return 80;
  if (/(upper.intermediate|good|جيد|فوق المتوسط)/.test(haystack)) return 70;
  if (/(intermediate|متوسط)/.test(haystack)) return 55;
  if (/(basic|elementary|beginner|مبتدئ|أساسي|اساسي)/.test(haystack)) return 30;
  return 70;
}

function proficiencyToDots(prof: { ar?: string; en?: string }): number {
  const pct = proficiencyToPct(prof);
  return Math.max(1, Math.min(5, Math.round(pct / 20)));
}

/** True only when the user actually entered a proficiency. Used to avoid
 *  fabricating a 70% gauge for languages with no rating. */
function isRated(prof: { ar?: string; en?: string }): boolean {
  return Boolean(`${prof.ar || ''}${prof.en || ''}`.trim());
}

export function LanguagesBlock({ profile, language, theme, block, strict }: Props) {
  if (profile.languages.length === 0) return null;

  const pick = (t: Parameters<typeof pickBilingual>[0]) =>
    strict ? pickBilingualStrict(t, language) : pickBilingual(t, language);

  const title = resolveSectionTitle(block, language);

  const mode = theme.atsMode ? 'text' : block.style.skillRenderMode || 'text';

  const styles = StyleSheet.create({
    // ── text mode (existing default) ──
    grid: directedStyle(language, {
      flexDirection: 'row',
      flexWrap: 'wrap',
    }),
    item: directedStyle(language, {
      width: '50%',
      marginBottom: 4,
      flexDirection: 'row',
      justifyContent: 'space-between',
      paddingRight: 12,
    }),
    name: {
      fontSize: theme.spacing.fontSize.body,
      fontWeight: 700,
      color: theme.colors.text,
      fontFamily: theme.typography[language].body.pdf,
    },
    proficiency: {
      fontSize: theme.spacing.fontSize.body,
      color: theme.colors.textMuted,
      fontFamily: theme.typography[language].body.pdf,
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
    dot: { width: 7, height: 7, borderRadius: 3.5 },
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
        <View style={styles.grid}>
          {profile.languages.map((lang) => (
            <View key={lang.id} style={styles.item}>
              <Text style={styles.name}>{pick(lang.name)}</Text>
              <Text style={styles.proficiency}>{pick(lang.proficiency)}</Text>
            </View>
          ))}
        </View>
      )}

      {mode === 'bars' && (
        <View style={styles.barsList}>
          {profile.languages.map((lang) => {
            // No rating entered → show just the name, no fabricated bar.
            if (!isRated(lang.proficiency)) {
              return (
                <View key={lang.id} style={styles.barRow}>
                  <Text style={styles.barLabel}>{pick(lang.name)}</Text>
                </View>
              );
            }
            const pct = proficiencyToPct(lang.proficiency);
            return (
              <View key={lang.id} style={styles.barRow}>
                <Text style={styles.barLabel}>{pick(lang.name)}</Text>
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
          {profile.languages.map((lang) => (
            <View key={lang.id} style={styles.dotsRow}>
              <Text style={styles.dotsLabel}>{pick(lang.name)}</Text>
              {isRated(lang.proficiency) && renderDots(proficiencyToDots(lang.proficiency))}
            </View>
          ))}
        </View>
      )}

      {mode === 'donut' && (
        <View style={styles.donutGrid}>
          {profile.languages.map((lang) => {
            // No rating entered → show just the name, no fabricated donut.
            if (!isRated(lang.proficiency)) {
              return (
                <View key={lang.id} style={styles.donutItem}>
                  <Text style={styles.donutLabel}>{pick(lang.name)}</Text>
                </View>
              );
            }
            const pct = proficiencyToPct(lang.proficiency);
            const circumference = 2 * Math.PI * 16;
            const filled = (pct / 100) * circumference;
            return (
              <View key={lang.id} style={styles.donutItem}>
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
                <Text style={styles.donutLabel}>{pick(lang.name)}</Text>
              </View>
            );
          })}
        </View>
      )}
    </SectionWrapper>
  );
}
