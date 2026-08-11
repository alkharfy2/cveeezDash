/**
 * Pure HTML-shell builder for the server PDF.
 *
 * Intentionally has NO React / CvDocument / react-dom-server import: Next's
 * App Router bundler rejects any module in the component graph that pulls in
 * `react-dom/server`. The actual renderToStaticMarkup(<CvDocument/>) call
 * lives in the route handler (server-only, where it's allowed); this module
 * just wraps the produced body markup in a self-contained printable document.
 */

/**
 * ⚠️ DASHBOARD PATCH. Upstream calls `cvFontFaceCss(origin)`, which points
 * Chromium at font URLs over HTTP. That silently fails here — see the full
 * diagnosis and the controlled experiment referenced in ./fonts-server.ts.
 * Fonts are embedded as data: URIs instead, so the render fetches nothing.
 *
 * `origin` stays in the options type and is still used for the watermark logo,
 * so the signature is unchanged for every caller.
 */
import { cvFontFaceCssInline } from './fonts-server';

export interface WrapCvHtmlOpts {
  language: 'ar' | 'en';
  /** Absolute origin so Chromium can resolve the @font-face TTF URLs. */
  origin: string;
  /** Page size for the print @page rule. Defaults to 'A4'. (A3/A4 feature) */
  pageSize?: string;
  /** Physical top/bottom print margin in mm. Defaults to 14 (the historical
   *  value). Must match resolveTheme's page-margin override so preview + PDF
   *  agree. Left/right come from the CV's own page padding, not @page. */
  marginTopMm?: number;
  marginBottomMm?: number;
  /** Page background color — paints the whole sheet (A3/A4). Defaults white. */
  pageBgColor?: string;
  /**
   * Free-tier corner watermark. When true, injects a bottom-right badge
   * (logo + "cveeez.net" + upgrade hint). Uses position:fixed which Chromium
   * print mode repeats on every PDF page. Decided server-side from the
   * caller's `pdf_no_watermark` entitlement — never trusted from the client.
   */
  watermark?: boolean;
  /**
   * When true, removes the 14mm physical print margin from the TOP of the
   * first page only. Used when the document's theme has a wave/curve
   * header decoration — the decorative band is meant to bleed to the very
   * top of the sheet (like the editor preview shows), and the 14mm @page
   * margin was leaving an awkward white strip above it. Subsequent pages
   * keep the 14mm top margin so flow content on page 2+ still breathes.
   */
  firstPageBleeds?: boolean;
}

export function wrapCvHtml(
  bodyMarkup: string,
  {
    language,
    origin,
    watermark = false,
    firstPageBleeds = false,
    pageSize = 'A4',
    marginTopMm = 14,
    marginBottomMm = 14,
    pageBgColor,
  }: WrapCvHtmlOpts,
): string {
  // IMPORTANT: dir on the page is LTR even for Arabic CVs — same as the
  // editor preview's viewport. Reason: the render layer's directedStyle()
  // helper was written for @react-pdf (which has no native RTL) and already
  // manually flips flex-direction / text-align / margins for Arabic. If the
  // browser then ALSO auto-flips (because dir=rtl), the two flips cancel
  // out → section titles appeared on the LEFT in the Arabic PDF. The fix
  // is to give the browser an LTR canvas and let directedStyle do all the
  // mirroring. Per-element Arabic text bidi still works because every Text
  // primitive carries unicode-bidi:plaintext (paragraph direction is
  // auto-detected from the first strong character).
  const upgradeHint = language === 'ar'
    ? 'ترقّ للنسخة بدون علامة'
    : 'Upgrade for a clean PDF';
  const watermarkHtml = watermark
    ? `<div class="cv-wm" aria-hidden="true"><img src="${origin}/images/logo.png" alt="" /><div class="cv-wm-text"><div class="cv-wm-brand">cveeez.net</div><div class="cv-wm-sub">${upgradeHint}</div></div></div>`
    : '';
  const watermarkCss = watermark
    ? `
/* Free-tier corner watermark — position:fixed makes Chromium repeat it on
 * every PDF page. Sits in the bottom-right margin so it never overlaps the
 * CV content. opacity:.55 keeps it readable but not screaming over the CV. */
.cv-wm{position:fixed;right:8mm;bottom:4mm;display:flex;align-items:center;gap:2.5mm;opacity:.55;pointer-events:none;z-index:9999}
.cv-wm img{height:8mm;width:8mm;object-fit:contain}
.cv-wm-text{font-family:'Cairo','Poppins',Arial,sans-serif;text-align:left;line-height:1}
.cv-wm-brand{font-size:11pt;font-weight:800;color:#0d9488;letter-spacing:.2px}
.cv-wm-sub{font-size:6.5pt;color:#475569;margin-top:0.8mm;font-weight:500}
`
    : '';

  return `<!doctype html>
<html lang="${language}" dir="ltr">
<head>
<meta charset="utf-8">
<style>
${cvFontFaceCssInline(bodyMarkup)}
/* Tailwind-preflight-equivalent reset. Critical: border:0 solid currentColor
 * default — without it, an element with only borderBottomWidth:1 inherits
 * the CSS default border-width:medium (3px) on the other 3 sides, and the
 * style-to-css helper's automatic border-style:solid paints a full BOX.
 * That's why section headers were boxed in the PDF but only underlined in
 * the editor preview (which inherits Tailwind's preflight). */
*,*::before,*::after{margin:0;padding:0;box-sizing:border-box;border:0 solid currentColor}
html,body{margin:0;padding:0;background:${pageBgColor || '#fff'}}
/* ── ATS-extractable Arabic text layer (PDF path only — the preview keeps its
 * pretty ligatures). Chromium maps a LIGATURE glyph to a multi-character
 * ToUnicode entry, and text extractors that reorder RTL glyph-by-glyph
 * (pdfium copy-paste, many ATS parsers) reverse those clusters: the
 * verified bug was Cairo extracting "شركة"→"رشكة", "حتى"→"حىت",
 * "عبدالله"→"عبدهللا". Empirically (scripted matrix over every shipped
 * Arabic TTF): the offending clusters in Cairo/Tajawal (شر, تى, الله) live
 * in the RLIG feature — "liga"/"clig"/"dlig"/"calt" off changed nothing.
 * With rlig disabled every glyph maps to exactly ONE codepoint and
 * extraction is clean, while the rendered text stays fully connected
 * (init/medi/fina do the joining; screenshots verified for 400+700, incl.
 * lam-alef words — only the ornamental الله ligature reverts to plain
 * letters). NEVER disable init/medi/fina.
 *
 * Amiri is the exception: rlig OFF there *breaks* extraction (a spurious
 * space appears inside وي pairs — "تطوير"→"تطو ير") and its lam-alef
 * needs the ligature. The [style*="Amiri"] override re-enables rlig for
 * any subtree whose inline font-family stack mentions Amiri (inline styles
 * are the only way fonts are set in this pipeline; font-feature-settings
 * is non-additive so the shorter list restores rlig's default ON). */
html{font-feature-settings:"liga" 0,"clig" 0,"dlig" 0,"rlig" 0}
[style*="Amiri"]{font-feature-settings:"liga" 0,"clig" 0,"dlig" 0}
/* Print pagination — Chromium ships flex items with an implicit
 * break-inside:avoid in some versions, which collapses two-column CVs
 * onto page 2 with a giant white rectangle below the shorter column.
 * Force the default back to "auto" for the flex column containers
 * that wrap our CV sections. Individual items (experience rows, etc.)
 * keep their own explicit break-inside:avoid via the inline style. */
[data-cv-page] > div, [data-cv-page] > div > div{break-inside:auto}
/* The Page primitive carries min-height:297mm so the editor preview
 * always shows a full A4-tall surface even for short CVs (UX: the
 * blank canvas should look like a real page). In PRINT that
 * min-height pushes the Page taller than the @page content area
 * (297mm > 269mm after 14mm top+bottom margins), so Chromium splits
 * one short CV into two pages with the second page entirely blank.
 * Override min-height in print so the Page grows only to its
 * content height — short CVs ship as a single page, long CVs still
 * paginate naturally based on content. */
[data-cv-page]{min-height:0 !important}
/* @page margin = the PHYSICAL margin Chromium leaves at the top/bottom of
 * EVERY printed page. Without it, content that flows to page 2 starts
 * flush at the very top of the sheet (the user reported the bare
 * page-2 start). The data-cv-page div's own top/bottom padding is
 * neutralised in the PDF so the first page doesn't get DOUBLE spacing
 * (its left/right padding stays — that's the side gutter the theme
 * controls). Result: every page has the same top/bottom breathing room. */
@page{size:${pageSize};margin:${marginTopMm}mm 0 ${marginBottomMm}mm 0}
${firstPageBleeds ? '@page :first{margin-top:0}' : ''}
body{-webkit-print-color-adjust:exact;print-color-adjust:exact}
[data-cv-page]{margin:0 auto;padding-top:0 !important;padding-bottom:0 !important}
/* Design watermark (A3/A4) — switch the one absolute overlay to fixed so
 * Chromium repeats it on EVERY printed page. Absolute spanned the whole
 * multi-page canvas and page breaks sliced the rotated label in half.
 * z-index stays as authored (0, under the z-index:1 content wrapper). */
[data-cv-design-wm]{position:fixed !important;top:0 !important;left:0 !important;right:0 !important;bottom:0 !important}
${watermarkCss}</style>
</head>
<body>${bodyMarkup}${watermarkHtml}</body>
</html>`;
}
