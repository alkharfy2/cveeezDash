/**
 * QrCodeBlock — renders a scannable QR code linking to the user's
 * portfolio/LinkedIn, or encoding their vCard contact info.
 *
 * Generated synchronously as an inline <svg> at render time using the
 * `qrcode` npm library (already a dependency for unrelated features).
 * Browser-only — pure JS, no canvas API needed for SVG output, works
 * inside Chromium-print and React DOM identically.
 *
 * ATS Mode fallback: when theme.atsMode is true the QR is hidden and
 * the underlying URL is printed as plain text. ATS parsers can read
 * the URL; they CAN'T read scan a QR pixel grid. Mode picked once at
 * render time so the PDF export matches the live preview.
 */

import React from 'react';
import QRCode from 'qrcode';
import { View, Text, StyleSheet, InlineLink, toHref } from '../primitives';
import type { Profile, Block } from '../../schema';
import type { ResolvedTheme } from '../../tokens';
import { directedStyle } from '../direction';
import { pickBilingual, pickBilingualStrict } from '../../schema/bilingual';

interface Props {
  profile: Profile;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  block: Block;
  strict?: boolean;
}

const SIZE_PX: Record<NonNullable<Block['qrConfig']>['size'], number> = {
  sm: 64,
  md: 96,
  lg: 128,
};

/**
 * Build a minimal vCard 3.0 from the Profile's contact fields. We
 * include name, title, email, phone, location, LinkedIn, and website
 * — only the fields the user actually filled. Phone scanners on
 * iOS/Android decode this and offer "Add to Contacts" automatically.
 */
function buildVCard(profile: Profile, language: 'ar' | 'en', strict = false): string {
  const pick = strict ? pickBilingualStrict : pickBilingual;
  const name = pick(profile.fullName, language);
  const title = pick(profile.jobTitle, language);
  const lines: string[] = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `FN:${name}`,
    title ? `TITLE:${title}` : '',
    profile.contact.email ? `EMAIL:${profile.contact.email}` : '',
    profile.contact.phone ? `TEL:${profile.contact.phone}` : '',
    profile.contact.location.en
      ? `ADR:;;;${profile.contact.location.en};;;`
      : profile.contact.location.ar
        ? `ADR:;;;${profile.contact.location.ar};;;`
        : '',
    profile.contact.linkedin ? `URL:${profile.contact.linkedin}` : '',
    profile.contact.website ? `URL:${profile.contact.website}` : '',
    'END:VCARD',
  ];
  return lines.filter(Boolean).join('\n');
}

// Module-level cache for the CPU-bound QR SVG so the live preview (which
// re-renders CvDocument on every keystroke) doesn't rebuild the QR matrix +
// re-serialize the SVG each character. Keyed by the QR's real inputs. A plain
// cache (not useMemo) works with the component's early returns AND the server
// renderToStaticMarkup PDF path (both call this synchronously during render).
const qrSvgCache = new Map<string, string>();
function qrSvgCached(payload: string, colorDark: string, size: number): string {
  const cacheKey = `${size}|${colorDark}|${payload}`;
  const hit = qrSvgCache.get(cacheKey);
  if (hit !== undefined) return hit;
  let out = '';
  try {
    QRCode.toString(
      payload,
      { type: 'svg', margin: 1, color: { dark: colorDark, light: '#FFFFFF' }, errorCorrectionLevel: 'M' },
      (err: Error | null | undefined, svg: string) => {
        if (!err && svg) out = svg;
      },
    );
  } catch {
    // Library can't render very long payloads (QR capacity ceiling) — fall back
    // to the text rendering below.
    out = '';
  }
  qrSvgCache.set(cacheKey, out);
  if (qrSvgCache.size > 64) {
    const oldest = qrSvgCache.keys().next().value;
    if (oldest !== undefined) qrSvgCache.delete(oldest);
  }
  return out;
}

export function QrCodeBlock({ profile, language, theme, block, strict }: Props) {
  const cfg = block.qrConfig;
  if (!cfg) return null;

  const pickLabel = (t: Parameters<typeof pickBilingual>[0]) =>
    strict ? pickBilingualStrict(t, language) : pickBilingual(t, language);

  // Resolve what we're encoding. Empty URL = render nothing (user is
  // mid-edit; don't show a broken QR placeholder).
  let payload = '';
  if (cfg.encode === 'url' || cfg.encode === 'text') {
    payload = cfg.value.trim();
  } else if (cfg.encode === 'vcard') {
    payload = buildVCard(profile, language, strict);
  }

  // ATS Mode → no QR, just the URL as text. ATS parsers can read URL
  // strings; they fail completely on QR images. We still wrap the
  // text in the same outer flex so the block doesn't disappear
  // entirely (layout stability when the user toggles ATS Mode).
  const isAtsMode = theme.atsMode;

  const size = SIZE_PX[cfg.size];

  // Generate the QR as an SVG string. The `qrcode` library's
  // toString() default returns a Promise, but its callback form fires
  // SYNCHRONOUSLY for SVG output (the underlying matrix computation
  // is pure CPU work — there's no I/O to async-wait for). We capture
  // the SVG via the callback and use it on the same render, which is
  // critical because CvDocument is also called via renderToStaticMarkup
  // server-side for the PDF export where useEffect never fires.
  // Memoized so the CPU-bound QR matrix build + SVG serialization only re-runs
  // when the QR's own inputs change — NOT on every unrelated keystroke (the live
  // preview re-renders CvDocument per keystroke). useMemo runs DURING render, so
  // the server renderToStaticMarkup PDF path still gets the SVG on the same pass.
  const svgMarkup = isAtsMode || !payload ? '' : qrSvgCached(payload, theme.colors.primary, size);

  // Empty payload (user mid-edit) → render nothing.
  if (!payload) return null;

  const styles = StyleSheet.create({
    container: directedStyle(language, {
      flexDirection: 'column',
      alignItems: 'center',
      gap: 4,
      marginBottom: theme.spacing.sectionGap,
    }),
    label: {
      fontSize: theme.spacing.fontSize.small,
      color: theme.colors.textMuted,
      textAlign: 'center',
      fontFamily: theme.typography[language].body.pdf,
    },
    fallbackText: {
      fontSize: theme.spacing.fontSize.small,
      color: theme.colors.text,
      fontFamily: theme.typography[language].body.pdf,
      wordBreak: 'break-all',
      maxWidth: 240,
      textAlign: 'center',
    },
  });

  // If we couldn't generate an SVG (or we're in ATS Mode), show the
  // text payload — for URLs that's the URL itself; for vCards we
  // show the email+phone summary that's most useful as fallback.
  if (isAtsMode || !svgMarkup) {
    const fallback =
      cfg.encode === 'vcard'
        ? `${profile.contact.email || ''} · ${profile.contact.phone || ''}`.replace(/^\s*·\s*|\s*·\s*$/g, '').trim()
        : payload;
    if (!fallback) return null;
    return (
      <View style={styles.container}>
        <Text style={styles.fallbackText}>
          {/* url-encoded QRs fall back to the URL as text — make it a real
              anchor so the printed PDF link is clickable. 'text'/'vcard'
              payloads aren't URLs, so they stay plain. */}
          {cfg.encode === 'url'
            ? <InlineLink href={toHref(fallback)}>{fallback}</InlineLink>
            : fallback}
        </Text>
        {cfg.label && (
          <Text style={styles.label}>{pickLabel(cfg.label)}</Text>
        )}
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {/* Native div with dangerouslySetInnerHTML so we can inline the
          SVG markup the qrcode lib returns. The View primitive is itself
          a <div> under the hood (see render/primitives.tsx) but its
          props type doesn't include dangerouslySetInnerHTML, so we drop
          to native here. The same Chromium-print pipeline handles both
          the same way. */}
      <div
        style={{
          width: size,
          height: size,
          padding: 4,
          backgroundColor: '#FFFFFF',
          borderRadius: 6,
          borderWidth: 1,
          borderStyle: 'solid',
          borderColor: theme.colors.border,
          boxSizing: 'border-box',
        }}
        dangerouslySetInnerHTML={{ __html: svgMarkup }}
      />
      {cfg.label && (
        <Text style={styles.label}>{pickLabel(cfg.label)}</Text>
      )}
    </View>
  );
}
