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
}

export async function buildCvHtml(opts: BuildCvHtmlOptions): Promise<string> {
  const doc = opts.document;

  // Mirror CvDocument's own default EXACTLY: a bilingual document with no
  // explicit language resolves to Arabic. Falling to English here would render
  // the teaser in a different language than the editor preview shows.
  const docLang: 'ar' | 'en' = doc.language === 'bilingual' ? 'ar' : doc.language;
  const lang: 'ar' | 'en' = opts.language || docLang || 'en';

  // Next's bundler rejects `react-dom/server` wherever it can statically see
  // it — including a literal dynamic import. A COMPUTED specifier can't be
  // traced, which is the working escape hatch for SSR-to-string inside a Node
  // route handler. Same trick as render-pdf; keep them in sync.
  const rdsSpecifier = ['react-dom', 'server'].join('/');
  const { renderToStaticMarkup } = (await import(
    /* webpackIgnore: true */ /* turbopackIgnore: true */ rdsSpecifier
  )) as typeof import('react-dom/server');

  const bodyMarkup = renderToStaticMarkup(
    React.createElement(CvDocument, {
      profile: opts.profile,
      document: doc,
      languageOverride: lang,
      // The HTML shell owns the watermark; the React tree must not draw a
      // second (legacy) one on top of it.
      showWatermark: false,
      atsMode: false,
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
