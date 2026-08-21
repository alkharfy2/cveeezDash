/**
 * Profile + Document → a printed PDF, with an automatic fit pass.
 *
 * Shared by both export routes. They were near-identical copies, and a
 * duplicated renderer is how the preview and the download start disagreeing —
 * which this feature has already done once today, in the language they printed.
 *
 * ── The fit pass ───────────────────────────────────────────────────────────
 *
 * A CV that spills three lines onto a third page looks like nobody checked it.
 * The renderer already has a tighter `compact` density; nothing was choosing it.
 *
 * Choosing it for EVERYONE would be wrong — a one-page CV rendered compact just
 * looks cramped — so this PRINTS IT BOTH WAYS and keeps the tighter one only
 * when it actually saved a page. A CV with genuinely three pages of history
 * keeps all three.
 */

import type { Profile, Document as CvDoc } from '@/lib/cv-v2/schema';
import { buildCvHtml } from '@/lib/cv-v2/render/build-cv-html';
import { launchCvBrowser } from '@/lib/cv-v2/render/launch-browser';
import { resolvePageSettings } from '@/lib/cv-v2/tokens';

export interface RenderCvPdfOptions {
  profile: Profile;
  document: CvDoc;
  language: 'ar' | 'en';
  /** Draw the free-tier watermark. Never true for a paid deliverable. */
  watermark?: boolean;
  /** Match the editor's ATS Mode pill, so the file matches the preview. */
  atsMode?: boolean;
  origin?: string;
}

/**
 * Page count, read from the PDF itself.
 *
 * Every page object carries `/Type /Page`. The trailing negative class excludes
 * `/Pages` (the tree node, which appears once and would inflate the count).
 */
function countPdfPages(buf: Buffer): number {
  return (buf.toString('latin1').match(/\/Type\s*\/Page[^sR]/g) || []).length;
}

export interface RenderCvPdfResult {
  pdf: Buffer;
  /** Printed page count of the PDF that is being returned. */
  pages: number;
  /** Whether the fit pass re-rendered tighter. */
  squeezed: boolean;
}

export async function renderCvPdf(opts: RenderCvPdfOptions): Promise<RenderCvPdfResult> {
  const pageSettings = resolvePageSettings(opts.document.theme);
  const format = pageSettings.sizeKey === 'letter' ? ('Letter' as const) : ('A4' as const);

  const html = async (doc: CvDoc) =>
    buildCvHtml({
      profile: opts.profile,
      document: doc,
      language: opts.language,
      watermark: opts.watermark === true,
      atsMode: opts.atsMode === true,
      origin: opts.origin,
    });

  const browser = await launchCvBrowser();
  try {
    const page = await browser.newPage();

    // Lay out at PAPER size (mm → CSS px at 96dpi), so media queries and any
    // viewport-relative units resolve the way they will on the sheet.
    const MM_TO_PX = 96 / 25.4;
    await page.setViewport({
      width: Math.round(pageSettings.widthMm * MM_TO_PX),
      height: Math.round(pageSettings.heightMm * MM_TO_PX),
    });

    const layout = async (doc: CvDoc) => {
      await page.setContent(await html(doc), { waitUntil: 'load', timeout: 30_000 });
      // Block until the web fonts have loaded. Without this, Arabic paints in a
      // fallback face for the first frame and the PDF ships unshaped glyphs.
      //
      // Passed as a STRING, not a closure: a closure handed to page.evaluate is
      // serialised with Function.prototype.toString and re-parsed inside
      // Chromium, so anything the bundler does to it — renaming, helper
      // injection — travels with it. A string has no identifiers to touch.
      await page.evaluate('document.fonts.ready.then(() => true)');
    };

    const print = () =>
      page.pdf({
        format,
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: false,
        // Margins belong entirely to the CSS @page rules wrapCvHtml emits;
        // puppeteer's own margin option would overpower them.
        margin: { top: '0', bottom: '0', left: '0', right: '0' },
      });

    await layout(opts.document);

    /**
     * Measure the PRINTED PAGE COUNT, not the content height.
     *
     * The first two attempts measured `scrollHeight` against the sheet. That
     * cannot work: scrollHeight is the CONTINUOUS height, while pagination
     * inserts breaks and refuses to split blocks, so a document measuring 1.98
     * pages printed as three. Measured, on this CV, exactly that.
     *
     * So render it and count. Then render it tighter and count again, and keep
     * the tighter one ONLY if it actually saved a page. That cannot make a CV
     * worse — it never lengthens one, and it never tightens a CV that gains
     * nothing from it — and it needs no threshold to be tuned.
     *
     * The second render costs a few seconds and only happens for multi-page
     * documents, which is where the problem lives.
     */
    let pdf = Buffer.from(await print());
    let pages = countPdfPages(pdf);
    let squeezed = false;

    if (pages > 1 && opts.document.theme?.density !== 'compact') {
      await layout({
        ...opts.document,
        theme: { ...opts.document.theme, density: 'compact' },
      });
      const tight = Buffer.from(await print());
      const tightPages = countPdfPages(tight);
      if (tightPages < pages) {
        pdf = tight;
        pages = tightPages;
        squeezed = true;
      }
    }

    return { pdf, pages, squeezed };
  } finally {
    // A leaked Chromium survives into the next invocation on a warm container.
    await browser.close().catch(() => {});
  }
}
