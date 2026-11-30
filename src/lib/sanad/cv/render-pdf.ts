import { buildCvHtml } from '../../cv-v2/render/build-cv-html';
import { launchCvBrowser } from '../../cv-v2/render/launch-browser';
import { resolvePageSettings } from '../../cv-v2/tokens';
import type { Document, Profile } from '../../cv-v2/schema';
import type { RenderCvPdfResult } from '../../cv-v2/render/render-cv-pdf';

type Options = { profile: Profile; document: Document; language: 'ar' | 'en' };
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

/** Sanad-only shell hook. cv-v2 is checksum-locked and its print wrapper has no
 * CSS/title option. Keep its HTML, embedded fonts, shaping and browser slot cap.
 * Feature settings are non-additive: retain the shell's ligature policy (including
 * Amiri's rlig exception), adding only kern=0. Never disable init/medi/fina.
 */
/** Arabic harakat (tanween, short vowels, shadda, sukun). Production Chromium 156 draws them as separate runs, and
 * pdftotext then splits the word around them («مؤسسًا» → «مؤسًس ا», «جنيهًا» → «جنيًه ا»), measured 2026-11-30 even with
 * kerning off. ATS parsers read that text layer, so Sanad prints Arabic without harakat. Meaning is unchanged, and
 * both gate engines already fold harakat (normalizeVerbatim), so verbatim checks are unaffected. */
export const stripHarakat = (text: string): string => text.replace(/[ً-ْ]/gu, '');

export async function buildSanadCvHtml(opts: Options): Promise<string> {
  // Harakat occur only in text nodes; the embedded fonts are base64 and the CSS is ASCII.
  const html = stripHarakat(await buildCvHtml({ ...opts, atsMode: true, watermark: false, origin: 'http://127.0.0.1' }));
  const name = stripHarakat(opts.profile.fullName[opts.language] || opts.profile.fullName.ar || opts.profile.fullName.en);
  return html.replace('</head>', `<title>${escapeHtml(name)}</title>
<style>
[data-cv-page], [data-cv-page] * {
  font-kerning: none !important;
  font-feature-settings: "liga" 0, "clig" 0, "dlig" 0, "rlig" 0, "kern" 0 !important;
  letter-spacing: 0 !important;
}
[data-cv-page] [style*="Amiri"], [data-cv-page] [style*="Amiri"] * {
  font-feature-settings: "liga" 0, "clig" 0, "dlig" 0, "kern" 0 !important;
}
[data-block-id="master-skills"] span { overflow: visible !important; }
</style></head>`);
}

const countPages = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type\s*\/Page[^sR]/g) ?? []).length;

/** Mirrors cv-v2's print/fit policy, with the Sanad shell applied on BOTH passes.
 * Reuse the shared launcher: its concurrency cap, timeout and close handling apply.
 */
export async function renderSanadCvPdf(opts: Options): Promise<RenderCvPdfResult> {
  const settings = resolvePageSettings(opts.document.theme);
  const browser = await launchCvBrowser();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: Math.round(settings.widthMm * 96 / 25.4), height: Math.round(settings.heightMm * 96 / 25.4) });
    const print = async (document: Document) => {
      await page.setContent(await buildSanadCvHtml({ ...opts, document }), { waitUntil: 'load', timeout: 30_000 });
      await page.evaluate('document.fonts.ready.then(() => true)');
      return Buffer.from(await page.pdf({ format: settings.sizeKey === 'letter' ? 'Letter' : 'A4',
        printBackground: true, preferCSSPageSize: true, displayHeaderFooter: false,
        margin: { top: '0', bottom: '0', left: '0', right: '0' } }));
    };
    let pdf = await print(opts.document), pages = countPages(pdf), squeezed = false;
    if (pages > 1 && opts.document.theme.density !== 'compact') {
      const tight = await print({ ...opts.document, theme: { ...opts.document.theme, density: 'compact' } });
      const tightPages = countPages(tight);
      if (tightPages < pages) { pdf = tight; pages = tightPages; squeezed = true; }
    }
    return { pdf, pages, squeezed };
  } finally { await browser.close().catch(() => {}); }
}
