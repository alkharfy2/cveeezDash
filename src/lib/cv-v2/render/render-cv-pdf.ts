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
 * looks cramped — so this MEASURES instead. It lays the document out, asks the
 * browser how tall the content actually is, and only when the overflow is a
 * small tail (a fraction of a page rather than a real page of content) does it
 * re-render tighter. A CV with genuinely three pages of history keeps them.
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
 * How much of a trailing page counts as "a spill worth squeezing out".
 *
 * 0.35 of a page ≈ a heading plus a few lines. Above that there is real content
 * on the last page and tightening the whole CV to save it would be trading a
 * readable document for a shorter one.
 */
const SPILL_THRESHOLD = 0.35;

export interface RenderCvPdfResult {
  pdf: Buffer;
  /** Measured page count as a fraction, e.g. 2.14 = two pages and a sliver. */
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

    /**
     * Make the viewport the PAPER, so a measurement means something.
     *
     * The first version compared content height against
     * `documentElement.clientHeight` — which is the BROWSER viewport, not the
     * printed page, so the ratio was unrelated to page count and the fit pass
     * never fired. Sizing the viewport to the sheet (mm → CSS px at 96dpi)
     * makes one viewport height equal exactly one printed page.
     */
    const MM_TO_PX = 96 / 25.4;
    const paperPx = Math.round(pageSettings.heightMm * MM_TO_PX);
    await page.setViewport({
      width: Math.round(pageSettings.widthMm * MM_TO_PX),
      height: paperPx,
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
     * Measure the spill, then decide.
     *
     * scrollHeight is the laid-out content height and the @page box gives the
     * printable height, so their ratio is the page count as a fraction — 2.08
     * means two pages and a sliver.
     */
    const contentPx = (await page.evaluate(
      'document.documentElement.scrollHeight',
    )) as number;
    const pages = contentPx / paperPx;
    const spill = pages - Math.floor(pages);

    // Only a TRAILING sliver, and only when there is a previous page for it to
    // fold back into — a single page that is 30% full is simply a short CV.
    const worthSqueezing = pages > 1 && spill > 0 && spill < SPILL_THRESHOLD;
    const alreadyTight = opts.document.theme?.density === 'compact';

    const squeezed = worthSqueezing && !alreadyTight;
    if (squeezed) {
      await layout({
        ...opts.document,
        theme: { ...opts.document.theme, density: 'compact' },
      });
    }

    return { pdf: Buffer.from(await print()), pages, squeezed };
  } finally {
    // A leaked Chromium survives into the next invocation on a warm container.
    await browser.close().catch(() => {});
  }
}
