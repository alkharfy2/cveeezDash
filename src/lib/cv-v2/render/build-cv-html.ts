/**
 * Profile + Document → a full HTML document ready for Chromium.
 *
 * Extracted for the WhatsApp bridge, which needs the same markup the PDF route
 * produces but none of its entitlement machinery (watermark decisions, template
 * paywall, download caps) — those are properties of a logged-in user exporting
 * their own CV, and the bridge has neither a session nor a tier.
 *
 * Deliberately NOT wired into /api/cv-v2/render-pdf. That route is the paid
 * export path for every user on the site, and its margin/bleed/ATS handling
 * carries several hard-won fixes; refactoring it while shipping a separate
 * feature is how those get quietly undone. If the two are ever unified, do it
 * as its own change with the PDF path's own tests.
 */

import React from 'react';
/**
 * ⚠️ DASHBOARD PATCH — a STATIC import, where upstream uses a computed
 * specifier behind `webpackIgnore`.
 *
 * Upstream's trick exists to defeat the Next 16 / Turbopack bundler, which
 * refuses `react-dom/server` anywhere it can statically see it. It is actively
 * harmful under Next 15 + webpack, and it fails only in PRODUCTION:
 *
 *   `webpackIgnore` leaves the import for the Node runtime to resolve, so
 *   react-dom/server loads in its own module realm and drags in its own copy of
 *   React — while the elements being rendered were created by the React that
 *   webpack bundled into the server graph. Two React instances, two sets of
 *   internals, and the renderer rejects perfectly good elements with
 *   "Objects are not valid as a React child (found: object with keys
 *   {$$typeof, type, key, ref, props})".
 *
 *   It cannot be caught locally by calling buildCvHtml directly (tsx has a
 *   single realm, so it passes), and it is not a build error. It surfaced on
 *   the first real production render — which is exactly what the phase-0 gate
 *   was for.
 *
 * A Route Handler is not a Server Component, so importing react-dom/server here
 * is legitimate; webpack resolves it against the same React and the realm split
 * disappears.
 */
import { CvDocument } from '@/lib/cv-v2';
import { wrapCvHtml } from '@/lib/cv-v2/render/cv-html';
import { resolvePageSettings, resolveTheme, MM_TO_PT } from '@/lib/cv-v2/tokens';
import type { Profile, Document as CvDoc } from '@/lib/cv-v2';

export interface BuildCvHtmlOptions {
  profile: Profile;
  document: CvDoc;
  language?: 'ar' | 'en';
  /** Draw the free-tier watermark badge. */
  watermark?: boolean;
  origin?: string;
  /**
   * ⚠️ DASHBOARD PATCH — upstream hardcodes atsMode:false here.
   *
   * The editor ships an "ATS Mode" toggle whose whole purpose is that the
   * PRINTED file matches it: in ATS mode the visual-only renderings (skill
   * bars, donuts, QR codes, decorative shapes) fall back to plain text an
   * applicant tracking system can actually extract. Hardcoding false meant a
   * moderator could turn ATS mode on, watch the preview change, and download a
   * PDF that ignored it.
   */
  atsMode?: boolean;
}

/**
 * ⚠️ DASHBOARD PATCH — resolve a react-dom/server that MATCHES the React that
 * actually created the elements.
 *
 * Upstream hardcodes a computed `react-dom/server` specifier. That is only half
 * the problem, and the missing half fails exclusively in a built Next app:
 *
 *   Next 15 does NOT use the app's own React on the server. It vendors its own
 *   — measured here as react 19.2.0-canary — and webpack resolves `react` in
 *   the app graph to that copy, regardless of `react: ^18.3.1` in package.json.
 *   Meanwhile `webpackIgnore` hands the specifier to the Node runtime, which
 *   resolves react-dom/server from node_modules: the real 18.3.1.
 *
 *   React 18 tags elements `Symbol.for('react.element')`; React 19 tags them
 *   `Symbol.for('react.transitional.element')`. So React 19 builds the tree and
 *   an 18 renderer refuses it, element by element:
 *     "Objects are not valid as a React child (found: object with keys
 *      {$$typeof, type, key, ref, props})"
 *
 *   Invisible locally — a plain tsx script has one React (18) on both sides and
 *   renders perfectly. It only appears once Next's bundler is in the picture,
 *   which is why it reached production before it was seen.
 *
 * The fix does not guess a version. It ASKS the React in hand which element
 * symbol it stamps, and picks the renderer that speaks the same dialect — so a
 * future Next that vendors React 20, or a plain Node script on React 18, both
 * keep working with no edit here.
 */
async function loadStaticMarkupRenderer(): Promise<{
  renderToStaticMarkup: (el: React.ReactElement) => string;
}> {
  const probe = React.createElement('div', null) as unknown as { $$typeof?: symbol };
  const isTransitional = probe.$$typeof === Symbol.for('react.transitional.element');

  // Computed, and webpackIgnore'd: Next errors out on any statically visible
  // `react-dom/server` in the app graph ("You're importing a component that
  // imports react-dom/server"), so it must stay opaque to the bundler.
  // next.config.ts outputFileTracingIncludes ships the vendored copy, since a
  // bundler-invisible import is also invisible to the tracer.
  // The '.js' is REQUIRED. This is a native ESM import at runtime, and ESM does
  // not do CommonJS extension guessing — a deep path into a package with no
  // matching exports entry must name the file exactly. `require()` of the same
  // path resolves fine, which makes this easy to get wrong.
  const specifier = isTransitional
    ? ['next/dist/compiled/react-dom', 'server.node.js'].join('/')
    : ['react-dom', 'server'].join('/');

  const mod = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ specifier)) as {
    renderToStaticMarkup?: (el: React.ReactElement) => string;
    default?: { renderToStaticMarkup?: (el: React.ReactElement) => string };
  };
  // Next's vendored build is CJS; depending on the interop path the exports can
  // arrive on the namespace or under `default`.
  const fn = mod.renderToStaticMarkup || mod.default?.renderToStaticMarkup;
  if (!fn) {
    throw new Error(`${specifier} exposed no renderToStaticMarkup`);
  }
  return { renderToStaticMarkup: fn };
}

export async function buildCvHtml(opts: BuildCvHtmlOptions): Promise<string> {
  const doc = opts.document;

  // Mirror CvDocument's own default EXACTLY: a bilingual document with no
  // explicit language resolves to Arabic. Falling to English here would render
  // the teaser in a different language than the editor preview shows.
  const docLang: 'ar' | 'en' = doc.language === 'bilingual' ? 'ar' : doc.language;
  const lang: 'ar' | 'en' = opts.language || docLang || 'en';

  const { renderToStaticMarkup } = await loadStaticMarkupRenderer();

  const bodyMarkup = renderToStaticMarkup(
    React.createElement(CvDocument, {
      profile: opts.profile,
      document: doc,
      languageOverride: lang,
      // The HTML shell owns the watermark; the React tree must not draw a
      // second (legacy) one on top of it.
      showWatermark: false,
      atsMode: opts.atsMode === true,
    }),
  );

  const pageSettings = resolvePageSettings(doc.theme);
  // The bilingual side-by-side layout forces compact density in the client
  // resolver; resolving with the same override keeps print margins matching
  // what the preview shows.
  const themeForMargins =
    doc.layout === 'bilingual-side-by-side'
      ? { ...doc.theme, density: 'compact' as const }
      : doc.theme;
  const spacing = resolveTheme(themeForMargins, doc.layout, false).spacing;

  return wrapCvHtml(bodyMarkup, {
    language: lang,
    origin: opts.origin || process.env.NEXT_PUBLIC_APP_URL || 'https://cveeez.net',
    watermark: opts.watermark === true,
    firstPageBleeds: false,
    pageSize: pageSettings.cssSize,
    marginTopMm: pageSettings.marginMm ?? spacing.pageMarginTop / MM_TO_PT,
    marginBottomMm: pageSettings.marginMm ?? spacing.pageMarginBottom / MM_TO_PT,
    pageBgColor: pageSettings.background?.color,
  });
}
