/**
 * HTML-backed drop-in replacements for the @react-pdf primitives.
 *
 * Every render/blocks/* component and CvDocument import { View, Text, Image,
 * Document, Page, StyleSheet, Font } from here instead of '@react-pdf/renderer'.
 * The component code is UNCHANGED — it just renders to real DOM now, so:
 *   • Arabic shapes/joins correctly (the browser's text engine, not react-pdf) → fixes bug B
 *   • the preview is plain DOM (no blob iframe reload) → fixes bug C
 *   • the SAME tree is printed to PDF by headless Chromium → zero renderer divergence
 *
 * Yoga→CSS parity handled here: flex-column default, border-box, and the
 * react-pdf style dialect via rnStyleToCss().
 */

import React from 'react';
import type { Style } from '@react-pdf/types';
import { rnStyleToCss, type RNStyleInput } from './style-to-css';

type RNStyle = RNStyleInput;

// react-pdf-only props that must never reach the DOM.
function stripPdfProps<T extends Record<string, unknown>>(p: T) {
  const {
    fixed: _f, wrap: _w, break: _b, render: _r, minPresenceAhead: _m,
    debug: _d, bookmark: _bk, ...rest
  } = p as Record<string, unknown>;
  void _f; void _w; void _b; void _r; void _m; void _d; void _bk;
  return rest;
}

export interface ViewProps {
  style?: RNStyle;
  children?: React.ReactNode;
  id?: string;
  className?: string;
  wrap?: boolean;
  fixed?: boolean;
  break?: boolean;
  /**
   * Stable DOM hook for the editor preview. Passed straight through to the
   * underlying <div> (react-pdf ignores unknown props). LivePreview measures
   * the [data-cv-sidebar] element to detect when a multi-column sidebar
   * overflows page 1 and would be silently cut from the printed PDF.
   */
  'data-cv-sidebar'?: string;
  /**
   * Marks the decorative design watermark (A3/A4). The PRINT stylesheets
   * (wrapCvHtml + PublicCvViewer's @media print) re-position this element
   * `fixed` so Chromium repeats it on EVERY printed page instead of slicing
   * one absolute overlay across page boundaries. On screen it stays absolute
   * (fixed would stick to the scroll viewport in the continuous preview).
   */
  'data-cv-design-wm'?: string;
}

export function View({ style, children, ...rest }: ViewProps) {
  const css = rnStyleToCss(style as never);
  return (
    <div
      {...stripPdfProps(rest)}
      style={{
        display: 'flex',
        flexDirection: 'column',
        boxSizing: 'border-box',
        ...css,
      }}
    >
      {children}
    </div>
  );
}

export interface TextProps {
  style?: RNStyle;
  children?: React.ReactNode;
  id?: string;
  fixed?: boolean;
  wrap?: boolean;
  hyphenationCallback?: unknown;
  /**
   * Marks the free-tier footer watermark line. PublicCvViewer's @media print
   * CSS re-positions it `fixed` at the sheet bottom so the browser's own
   * Save-as-PDF repeats it on EVERY page (absolute-bottom only marked the
   * last page), mirroring wrapCvHtml's position:fixed badge approach.
   */
  'data-cv-wm'?: string;
}

export function Text({ style, children, ...rest }: TextProps) {
  const css = rnStyleToCss(style as never);
  // A <span> with display:block behaves like react-pdf's <Text> (its own
  // line, valid flex item). A <Text> nested inside another <Text> stays an
  // inline span (no display override here unless the style sets one), so
  // mixed Arabic/Latin/digit runs shape together. pre-wrap honours explicit
  // "\n" and wraps; unicode-bidi:plaintext orders mixed runs correctly.
  return (
    <span
      {...stripPdfProps(rest)}
      style={{
        display: 'block',
        whiteSpace: 'pre-wrap',
        unicodeBidi: 'plaintext',
        boxSizing: 'border-box',
        // Break a long UNBREAKABLE token (email, URL, hashtag, long German-style
        // compound) instead of letting it run off the right edge of the page /
        // column — react-pdf clipped these silently; the DOM/Chromium print
        // pipeline would otherwise overflow the A4 sheet. 'break-word' only
        // kicks in when the word would actually overflow, so normal text is
        // untouched. Explicit style can still override via `css` below.
        overflowWrap: 'break-word',
        wordBreak: 'break-word',
        ...css,
      }}
    >
      {children}
    </span>
  );
}

export interface ImageProps {
  src?: string;
  source?: string;
  style?: RNStyle;
}

/**
 * SSRF LOCK on every image this renderer emits.
 *
 * `profile.photoUrl` is `z.string()` with no URL validation, and the PDF route
 * renders whatever `document` the caller POSTs. When Chromium prints that page
 * it FETCHES each `<img src>` — from inside the serverless function, on our
 * network, with our egress. An unvalidated URL there is a request forger:
 * point it at cloud metadata or an internal host and the server makes the call.
 *
 * This is the same guard, for the same reason, that `isOwnR2Url` already
 * applies to harvest's file reads (see cv-harvest/sources.ts). A prefix lock on
 * our own bucket rather than a blocklist of private ranges, because a blocklist
 * is a guessing game against DNS rebinding and redirects.
 *
 * `data:` is allowed: it carries its own bytes and causes no request. Anything
 * else renders as no image rather than as a fetch — a missing avatar is a
 * cosmetic problem, an outbound call to an attacker's host is not.
 */
function safeImageSrc(raw: string): string {
  const url = raw.trim();
  if (!url) return '';
  if (url.startsWith('data:image/')) return url;

  const base = (process.env.NEXT_PUBLIC_R2_PUBLIC_URL || '').trim();
  if (!base) return '';
  try {
    /**
     * Compare the HOST, never the string prefix.
     *
     * `startsWith(base)` looked like a lock and was decorative. Both of these
     * passed it, and both fetch an attacker's server:
     *
     *   https://<base>.attacker.dev/payload.png   — a longer hostname
     *   https://<base>@evil.com/x.png             — <base> is userinfo; the
     *                                               real host is evil.com
     *
     * Parsing gives the browser's own answer to "what host will this actually
     * contact", which is the only question that matters here.
     */
    const u = new URL(url);
    const allowed = new URL(base);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    if (u.host === allowed.host) return url;
    // Refusing is right; refusing INVISIBLY is not. A photo that renders as
    // nothing with no trace is indistinguishable from a bug in the template,
    // and someone would go looking in the wrong place for it.
    console.warn(`[cv-v2] image refused — host not on our bucket: ${u.host}`);
    return '';
  } catch {
    // Not a parseable absolute URL — including protocol-relative "//host/x",
    // which a browser would resolve against the page and fetch.
    return '';
  }
}

export function Image({ src, source, style }: ImageProps) {
  const css = rnStyleToCss(style as never);
  const url = safeImageSrc(src ?? source ?? '');
  if (!url) return null;
  // objectFit cover matches react-pdf's default image scaling for avatars.
  // eslint-disable-next-line @next/next/no-img-element
  return <img alt="" src={url} style={{ objectFit: 'cover', ...css }} />;
}

export interface PageProps {
  size?: string;
  orientation?: string;
  style?: RNStyle;
  children?: React.ReactNode;
  wrap?: boolean;
}

/** Physical page dimensions in mm, keyed by the `size` prop. A4 default;
 *  Letter (US/Canada) is 215.9 × 279.4mm. Mirrors PAGE_DIMENSIONS in
 *  tokens/spacing.ts (kept local so this presentation module has no token dep). */
const PAGE_MM: Record<string, { w: number; h: number }> = {
  a4: { w: 210, h: 297 },
  A4: { w: 210, h: 297 },
  letter: { w: 215.9, h: 279.4 },
  Letter: { w: 215.9, h: 279.4 },
};

/**
 * One page surface. `size` selects A4 (default) or Letter — previously this
 * prop was stripped and the sheet was hardcoded to 210×297mm, so a Letter
 * document overflowed the wrapper and clipped. Multi-page flow is handled by
 * Chromium when printing (CSS @page) and is irrelevant on screen (the preview
 * scrolls). min-height keeps a short CV looking like a full page.
 */
export function Page({ style, children, size = 'a4' }: PageProps) {
  const css = rnStyleToCss(style as never);
  const dim = PAGE_MM[size] ?? PAGE_MM.a4;
  const sizeKey = dim === PAGE_MM.letter ? 'letter' : 'a4';
  return (
    <div
      data-cv-page={sizeKey}
      style={{
        width: `${dim.w}mm`,
        minHeight: `${dim.h}mm`,
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        position: 'relative',
        // No overflow:hidden — a long CV must paginate across pages when
        // Chromium prints it (and just scrolls in the on-screen preview).
        ...css,
      }}
    >
      {children}
    </div>
  );
}

export function Document({ children }: { children?: React.ReactNode; title?: string }) {
  return <>{children}</>;
}

/**
 * Build an href for a stored contact value. Users type bare domains
 * ("linkedin.com/in/x") — prepend https:// when the scheme is missing so the
 * anchor resolves. kind 'email' produces a mailto: link. Returns '' for
 * empty/whitespace values (InlineLink then renders plain text).
 */
export function toHref(value: string | null | undefined, kind: 'url' | 'email' = 'url'): string {
  const v = (value ?? '').trim();
  if (!v) return '';
  if (kind === 'email') return `mailto:${v}`;
  // Already has a scheme (https:, http:, mailto:, tel:, …) — keep as-is.
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return v;
  // Bare domain / path — strip protocol-relative slashes then prefix https.
  return `https://${v.replace(/^\/+/, '')}`;
}

/**
 * InlineLink — a real <a> anchor so Chromium's page.pdf() emits clickable
 * link annotations for contact/profile URLs. Rendered INSIDE a Text primitive
 * so the outer <span> (layout, bidi, font) is byte-identical to the plain-text
 * rendering — the ATS text layer doesn't change, only the annotation is added.
 *
 * By default styling is fully inherited (no color/underline of its own) — the
 * historical behavior. Pass `color` to paint the link with the theme's
 * hyperlink color and `underline` to add the classic hyperlink underline, so
 * contact/URL text visibly reads as a clickable link (and the color is
 * user-controllable via theme.customColors.link). With an empty href it
 * degrades to plain children, so callers don't need to branch.
 */
export function InlineLink({
  href,
  children,
  color,
  underline,
  style,
}: {
  href?: string;
  children?: React.ReactNode;
  color?: string;
  underline?: boolean;
  /** Extra inline CSS merged onto the anchor/span — used by the item-URL
   *  labels ("Link"/"رابط") to render smaller/lighter than the bold item
   *  title they sit next to. */
  style?: React.CSSProperties;
}) {
  if (!href) {
    // No href → not clickable. Still honor an explicit link color so the
    // plain-text fallback (e.g. an ATS-mode URL) can match the styled links.
    if (color || style) {
      return (
        <span style={{ color, textDecoration: underline ? 'underline' : 'none', ...style }}>
          {children}
        </span>
      );
    }
    return <>{children}</>;
  }
  return (
    <a
      href={href}
      style={{
        color: color ?? 'inherit',
        textDecoration: underline ? 'underline' : 'none',
        ...style,
      }}
    >
      {children}
    </a>
  );
}

/**
 * StyleSheet.create is identity — the blocks keep authoring react-pdf style
 * objects; View/Text/Image convert them at render time via rnStyleToCss.
 */
export const StyleSheet = {
  // Mirror @react-pdf's signature: constraining each entry to Style keeps
  // `styles.foo` typed as Style (so directedStyle(language, styles.foo) and
  // other consumers still type-check) — identity at runtime.
  create<T extends Record<string, Style>>(styles: T): T {
    return styles;
  },
  absoluteFillObject: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
  } as const,
  flatten(style: RNStyle) {
    return rnStyleToCss(style as never);
  },
};

/**
 * Font registration is a no-op now: the browser/Chromium loads the same
 * /public/fonts/cv-v2 TTFs via @font-face (see render/fonts.ts → cvFontFaceCss).
 * Kept so existing `Font.register(...)` calls don't break.
 */
export const Font = {
  register(_opts: unknown) { void _opts; },
  registerHyphenationCallback(_cb: unknown) { void _cb; },
  getRegisteredFonts() { return {}; },
  clear() {},
};

export type { CSSProperties } from 'react';
