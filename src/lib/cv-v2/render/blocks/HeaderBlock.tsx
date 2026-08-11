/**
 * HeaderBlock — name, job title, photo, contact info.
 *
 * Header is the only block that's always at the top of a Document and never has
 * a section title. It does its own layout (photo + text grid) instead of using
 * SectionWrapper.
 */

import React from 'react';
import { View, Text, Image, StyleSheet, InlineLink, toHref } from '../primitives';
import type { Profile, Block } from '../../schema';
import type { ResolvedTheme } from '../../tokens';
import { pickBilingual, pickBilingualStrict } from '../../schema/bilingual';
import { directedStyle, resolveAlign } from '../direction';

interface HeaderBlockProps {
  profile: Profile;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  block: Block;
  strict?: boolean;
  /**
   * Suppress the photo. Used by the bilingual side-by-side layout, which
   * renders the header once per language column — without this the SAME photo
   * printed twice. The bilingual branch hides it here and draws a single
   * shared photo above both columns instead.
   */
  hidePhoto?: boolean;
}

interface ContactItem {
  text: string;
  isLatin: boolean;
  /** When set, the text renders inside a real <a> so the printed PDF gets a
   *  clickable link annotation. Visible text stays identical (ATS-safe). */
  href?: string;
}

export function HeaderBlock({ profile, language, theme, block, strict, hidePhoto }: HeaderBlockProps) {
  const { colors, spacing, decorations } = theme;
  const fonts = theme.typography[language];
  // Per-block alignment (A2): logical → physical for this language. Applies to
  // the name + job title text and centers the contact row.
  const headerAlign = resolveAlign(language, block.style.align);

  const pick = (t: Parameters<typeof pickBilingual>[0]) =>
    strict ? pickBilingualStrict(t, language) : pickBilingual(t, language);

  // Photo shape — circle (default), square, or rounded square. Border
  // ring color/width come from decorations (admin-set) or fall back to
  // the historical "primary @ 2px" baseline.
  const photoSize = 72;
  const photoBorderRadius =
    decorations.photoShape === 'square'
      ? 0
      : decorations.photoShape === 'rounded'
        ? 14
        : photoSize / 2;
  const photoRingColor = decorations.photoRingColor || colors.primary;
  const photoRingWidth = decorations.photoRingWidth ?? 2;

  // Name treatment — 'block-accent' makes the name big and accent-colored
  // (like the creative-modern preset reference), with the job title in a
  // calmer text color and smaller size below.
  const isBlockAccent = decorations.nameStyle === 'block-accent';

  const styles = StyleSheet.create({
    container: {
      marginBottom: spacing.sectionGap,
      paddingBottom: 14,
      borderBottomWidth: isBlockAccent ? 0 : 2,
      borderBottomColor: colors.primary,
    },
    body: directedStyle(language, {
      flexDirection: 'row',
      alignItems: 'flex-start',  // top-align so photo doesn't pull text down
      gap: 16,
    }),
    photo: {
      width: photoSize,
      height: photoSize,
      borderRadius: photoBorderRadius,
      borderWidth: photoRingWidth,
      borderColor: photoRingColor,
    },
    text: { flex: 1 },
    name: {
      fontFamily: fonts.heading.pdf,
      fontSize: isBlockAccent ? Math.round(spacing.fontSize.h1 * 1.35) : spacing.fontSize.h1,
      fontWeight: isBlockAccent ? 800 : 700,
      lineHeight: 1.1,
      color: isBlockAccent ? colors.accent : colors.primary,
      marginBottom: 4,
      ...directedStyle(language, { textAlign: 'left' }),
      ...(headerAlign ? { textAlign: headerAlign } : {}),
    },
    jobTitle: {
      fontFamily: fonts.heading.pdf,
      fontSize: spacing.fontSize.h3,
      fontWeight: isBlockAccent ? 500 : 600,
      lineHeight: 1.2,
      color: isBlockAccent ? colors.textMuted : colors.accent,
      marginBottom: 8,
      ...directedStyle(language, { textAlign: 'left' }),
      ...(headerAlign ? { textAlign: headerAlign } : {}),
    },
    contactRow: {
      ...directedStyle(language, {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'baseline',
        gap: 0,                   // gap is handled by the inline separator items
      }),
      // Center the contact row when the header is centered (align start/end keep
      // the natural start-edge flow in v1).
      ...(block.style.align === 'center' ? { justifyContent: 'center' as const } : {}),
    },
    contactItem: {
      fontSize: spacing.fontSize.small,
      lineHeight: 1.3,
      color: colors.textMuted,
      fontFamily: fonts.body.pdf,
    },
    contactItemLatin: {
      // Latin font for emails / URLs / phone numbers
      fontSize: spacing.fontSize.small,
      lineHeight: 1.3,
      color: colors.textMuted,
      fontFamily: theme.typography.en.body.pdf,
    },
    // Clickable contact items (email / LinkedIn) — painted in the theme's
    // controllable hyperlink color so they visibly read as links, not muted
    // grey text. Latin font (they're always Latin URLs/emails).
    contactItemLink: {
      fontSize: spacing.fontSize.small,
      lineHeight: 1.3,
      color: colors.link,
      fontFamily: theme.typography.en.body.pdf,
    },
    sep: {
      fontSize: spacing.fontSize.small,
      lineHeight: 1.3,
      color: colors.textMuted,
      marginHorizontal: 6,
    },
  });

  const name = pick(profile.fullName);
  const jobTitle = pick(profile.jobTitle);
  const location = pick(profile.contact.location);

  // Build contact items list once, then render with separators between (not before).
  // This fixes the RTL bug where the previous "{sep}item" pattern produced
  // asymmetric punctuation (only the first item lacked a leading bullet).
  const contactItems: ContactItem[] = [];
  // email + linkedin carry an href so the printed PDF gets clickable link
  // annotations; phone stays plain text (tel: links are unusual in a CV PDF).
  if (profile.contact.email) contactItems.push({ text: profile.contact.email, isLatin: true, href: toHref(profile.contact.email, 'email') });
  if (profile.contact.phone) contactItems.push({ text: profile.contact.phone, isLatin: true });
  if (location) contactItems.push({ text: location, isLatin: false });
  if (profile.contact.linkedin) contactItems.push({ text: profile.contact.linkedin, isLatin: true, href: toHref(profile.contact.linkedin) });
  // website + github — data the user entered was silently dropped from the PDF
  // header while the Word export printed it (F12 parity). Portfolio stays out:
  // it renders via the dedicated portfolio-link block (same rule as DOCX).
  if (profile.contact.website) contactItems.push({ text: profile.contact.website, isLatin: true, href: toHref(profile.contact.website) });
  if (profile.contact.github) contactItems.push({ text: profile.contact.github, isLatin: true, href: toHref(profile.contact.github) });

  return (
    <View style={styles.container}>
      <View style={styles.body}>
        {profile.photoUrl && !hidePhoto ? (
          <Image src={profile.photoUrl} style={styles.photo} />
        ) : null}
        <View style={styles.text}>
          <Text style={styles.name}>{name}</Text>
          {jobTitle ? <Text style={styles.jobTitle}>{jobTitle}</Text> : null}
          <View style={styles.contactRow}>
            {contactItems.map((item, i) => (
              <React.Fragment key={i}>
                {i > 0 ? <Text style={styles.sep}>•</Text> : null}
                <Text
                  style={
                    item.href
                      ? styles.contactItemLink
                      : item.isLatin
                        ? styles.contactItemLatin
                        : styles.contactItem
                  }
                >
                  <InlineLink
                    href={item.href}
                    color={item.href ? colors.link : undefined}
                    underline={Boolean(item.href)}
                  >
                    {item.text}
                  </InlineLink>
                </Text>
              </React.Fragment>
            ))}
          </View>
        </View>
      </View>
    </View>
  );
}
