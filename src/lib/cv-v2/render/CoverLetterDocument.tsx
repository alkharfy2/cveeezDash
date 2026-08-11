/**
 * Cover Letter PDF — minimal one-page document for downloading via
 * @react-pdf/renderer. Reuses cveeez 2.0 fonts.
 *
 * Layout:
 *   - Header: full name + contact line (email · phone · location)
 *   - Body: 3-4 paragraphs from the AI-generated letter (either AR or EN
 *     based on which language the user picks)
 *   - Footer: date + city
 */

import React from 'react';
import { Document, Page, View, Text, Image, StyleSheet } from './primitives';
import type { Profile } from '../schema';
import { pickBilingual } from '../schema/bilingual';
import { registerPdfFonts } from './fonts';

interface Props {
  profile: Profile;
  letter: string;           // AI-generated body
  language: 'ar' | 'en';
  targetCompany?: { ar: string; en: string };
  /**
   * Free-tier watermark — when true, renders a small footer line on every
   * page reading "Made with cveeez.net · upgrade for clean PDF". Pro/Business
   * callers pass false (or omit, since default is false).
   */
  showWatermark?: boolean;
}

export function CoverLetterDocument({ profile, letter, language, targetCompany, showWatermark = false }: Props) {
  registerPdfFonts();

  const isAr = language === 'ar';
  const name = pickBilingual(profile.fullName, language);
  const location = pickBilingual(profile.contact.location, language);

  // Contact line — non-empty pieces joined with bullet separator.
  const contactBits = [profile.contact.email, profile.contact.phone, location, profile.contact.linkedin]
    .filter((v) => v && v.trim());
  const contactLine = contactBits.join('  ·  ');

  const today = new Date().toLocaleDateString(isAr ? 'ar-SA' : 'en-GB');
  const company = targetCompany ? pickBilingual(targetCompany, language) : '';

  const watermarkUpgradeHint = isAr
    ? 'ترقّ للنسخة بدون علامة'
    : 'Upgrade for a clean PDF';

  const styles = StyleSheet.create({
    page: {
      // Watermark needs breathing room at the bottom-right; bump the bottom
      // padding slightly when active so the body never collides with the badge.
      padding: 56,
      paddingBottom: showWatermark ? 72 : 56,
      fontFamily: isAr ? 'Cairo' : 'Poppins',
      fontSize: 11,
      color: '#1f2937',
      direction: isAr ? 'rtl' : 'ltr',
    },
    // Corner watermark: logo + brand + upgrade hint, bottom-right of every
    // page. Replaces the previous thin centred footer line which was so
    // small users couldn't tell the page WAS watermarked at all.
    watermark: {
      position: 'absolute',
      bottom: 24,
      right: 40,
      flexDirection: 'row',
      alignItems: 'center',
      opacity: 0.6,
    },
    watermarkLogo: {
      width: 22,
      height: 22,
      marginEnd: 8,
    },
    watermarkBrand: {
      fontSize: 11,
      fontWeight: 700,
      color: '#0d9488',
      fontFamily: 'Poppins',
      lineHeight: 1,
    },
    watermarkSub: {
      fontSize: 7,
      color: '#6b7280',
      fontFamily: isAr ? 'Cairo' : 'Poppins',
      marginTop: 2,
    },
    name: {
      fontSize: 22,
      fontWeight: 700,
      textAlign: isAr ? 'right' : 'left',
      marginBottom: 4,
    },
    contact: {
      fontSize: 9,
      color: '#6b7280',
      textAlign: isAr ? 'right' : 'left',
      marginBottom: 24,
    },
    dateRow: {
      flexDirection: isAr ? 'row-reverse' : 'row',
      justifyContent: 'space-between',
      fontSize: 10,
      color: '#374151',
      marginBottom: 24,
    },
    body: {
      fontSize: 11,
      lineHeight: 1.55,
      textAlign: isAr ? 'right' : 'left',
    },
    paragraph: {
      marginBottom: 12,
    },
  });

  // Split body into paragraphs — model produces \n\n or single \n between them.
  const paragraphs = letter
    .split(/\n\s*\n|\r\n\r\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  return (
    <Document>
      <Page size="A4" style={styles.page}>
        <Text style={styles.name}>{name}</Text>
        <Text style={styles.contact}>{contactLine}</Text>
        <View style={styles.dateRow}>
          <Text>{today}</Text>
          {company ? <Text>{company}</Text> : null}
        </View>
        <View style={styles.body}>
          {paragraphs.map((p, i) => (
            <Text key={i} style={styles.paragraph}>{p}</Text>
          ))}
        </View>
        {showWatermark && (
          <View style={styles.watermark} fixed>
            <Image src="/images/logo.png" style={styles.watermarkLogo} />
            <View>
              <Text style={styles.watermarkBrand}>cveeez.net</Text>
              <Text style={styles.watermarkSub}>{watermarkUpgradeHint}</Text>
            </View>
          </View>
        )}
      </Page>
    </Document>
  );
}
