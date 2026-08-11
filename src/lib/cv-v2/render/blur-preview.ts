/**
 * Teaser rendering for the WhatsApp funnel: the top of a CV readable, the rest
 * genuinely blurred, as a flattened image.
 *
 * ⚠️ THE OUTPUT MUST BE A RASTER IMAGE, NEVER A PDF.
 *
 * A PDF keeps text as text. Applying a blur to a layer above it hides nothing —
 * the words underneath are still selectable, copyable, and extractable by any
 * competent PDF reader in seconds. The whole "pay to see the rest" mechanic
 * would be defeated by Ctrl+A. A screenshot is composited pixels: there is no
 * text left to recover.
 *
 * The obscuring is done with PAINT-TIME effects only — never `backdrop-filter`,
 * which is GPU-composited and can silently do nothing under the software
 * renderer headless Chromium uses. See the long note in `overlayScript`; this
 * header used to describe the backdrop-filter approach, which is exactly the
 * thing that must not be restored.
 */

import { launchCvBrowser } from './launch-browser';

/** Fraction of the page left readable. Owner decision: the first third. */
const CLEAR_FRACTION = 0.33;

/** A4 at 96dpi, doubled so the image still reads well when WhatsApp recompresses it. */
const VIEWPORT_WIDTH = 794;
const VIEWPORT_HEIGHT = 1123;
const DEVICE_SCALE = 2;

export interface BlurPreviewOptions {
  /** Full HTML document, as produced by wrapCvHtml. */
  html: string;
  /**
   * Language of the unlock BAND — not of the CV.
   *
   * These are two different things and conflating them was wrong: the band is a
   * sales message addressed to the person reading WhatsApp, while the CV's
   * language is whatever they are applying for jobs in. An Egyptian client
   * ordering an English CV was shown "The rest is locked" in a chat conducted
   * entirely in Arabic. Defaults to Arabic, because the funnel speaks Arabic.
   */
  language?: 'ar' | 'en';
  /** Price shown on the unlock band, in EGP. */
  priceEgp: number;
}

/**
 * ⚠️ DASHBOARD PATCH (the only divergence from the site's copy of this file).
 *
 * Upstream inlines a launcher whose local branch imports the full `puppeteer`
 * package. The dashboard does not depend on it — see render/launch-browser.ts
 * for why — so the launcher is shared from there instead. Serverless behaviour
 * is byte-for-byte identical to upstream.
 */
const launchBrowser = launchCvBrowser;

/**
 * The overlay. Injected after the page has painted so it sits above everything
 * the CV drew, whatever the template's own stacking looks like.
 */
function overlayScript(clearFraction: number, language: 'ar' | 'en', priceEgp: number): string {
  const isAr = language === 'ar';
  const headline = isAr ? '🔒 الجزء الباقي مقفول' : '🔒 The rest is locked';
  const cta = isAr
    ? `ادفع ${priceEgp} جنيه واستلم السيرة كاملة PDF + Word`
    : `Pay ${priceEgp} EGP to unlock the full CV (PDF + Word)`;
  // The clear region in PIXELS of the rendered page, so it lines up with the
  // lock band — which is positioned against the viewport, not the content.
  const clearPx = Math.round(VIEWPORT_HEIGHT * clearFraction);

  // ⚠️ NO backdrop-filter ANYWHERE in here.
  //
  // backdrop-filter is composited GPU-side. Headless Chromium — and
  // @sparticuz/chromium on serverless in particular — renders through
  // SwiftShader in software, where it can silently do NOTHING. The failure is
  // invisible: the screenshot succeeds, the teaser looks like a normal render,
  // and we have just handed the client their complete CV for free. A paywall
  // whose enforcement depends on GPU compositing is not a paywall.
  //
  // Instead, two INDEPENDENT paint-time effects, either of which alone makes
  // the text unreadable:
  //   1. filter: blur() on the content — a paint filter, applied in software.
  //   2. transparent text + a text-shadow glow — pure text rasterisation, with
  //      no filter or compositing involved at all. Even if every filter in the
  //      pipeline were dropped, there are no glyph edges left to read.
  // Then a crisp, unmodified CLONE is clipped over the top third.
  return `
    (function () {
      var body = document.body;

      // Wrap everything so we can treat the CV as one element.
      var wrap = document.createElement('div');
      wrap.id = '__cv_blur';
      while (body.firstChild) wrap.appendChild(body.firstChild);
      body.appendChild(wrap);

      var style = document.createElement('style');
      style.textContent = [
        '#__cv_blur{filter:blur(7px)}',
        // Defence 2 — works with zero filter support.
        '#__cv_blur *{color:transparent !important;',
        'text-shadow:0 0 10px rgba(15,23,42,0.78) !important;',
        '-webkit-text-fill-color:transparent !important}',
        // The crisp copy is a sibling with a different id, so neither rule above
        // reaches it.
        //
        // ⚠️ CLIPPED IN PIXELS, NOT PERCENT — this is a paywall, and a percent
        // is a percentage of the CLONE'S OWN HEIGHT, which is the whole CV.
        // The lock band is positioned against the VIEWPORT. So the two agreed
        // only for a CV that happens to be exactly one page: on a two-page CV
        // the clear region ran to 33% of ~2200px while the band sat at 33% of
        // 1123px, leaving a strip of perfectly readable text BELOW the "الجزء
        // الباقي مقفول" band. The longer the CV, the more leaked — the exact
        // customers with the most to hide.
        '#__cv_clear{position:absolute;top:0;left:0;right:0;',
        'clip-path:inset(0 0 calc(100% - ' + ${JSON.stringify(clearPx)} + 'px) 0);',
        '-webkit-clip-path:inset(0 0 calc(100% - ' + ${JSON.stringify(clearPx)} + 'px) 0);',
        'z-index:2147483645}'
      ].join('');
      document.head.appendChild(style);

      var clear = wrap.cloneNode(true);
      clear.id = '__cv_clear';
      body.appendChild(clear);

      var band = document.createElement('div');
      band.setAttribute('dir', '${isAr ? 'rtl' : 'ltr'}');
      band.setAttribute('style', [
        'position:fixed','left:0','right:0',
        'top:' + ${JSON.stringify(clearFraction * 100)} + '%',
        'transform:translateY(-50%)',
        'padding:14px 18px',
        'background:linear-gradient(90deg,#0f766e,#0d9488)',
        'color:#ffffff',
        'font-family:system-ui,-apple-system,\\'Segoe UI\\',Tahoma,sans-serif',
        'text-align:center',
        'z-index:2147483647',
        'box-shadow:0 6px 24px rgba(0,0,0,0.25)'
      ].join(';'));
      band.innerHTML =
        '<div style="font-size:19px;font-weight:800;margin-bottom:4px">${headline}</div>' +
        '<div style="font-size:15px;opacity:.95">${cta}</div>';
      document.body.appendChild(band);
    })();
  `;
}

/**
 * Render a CV to a teaser PNG.
 *
 * Returns raw PNG bytes. The caller decides where they go — this module
 * deliberately owns no storage so it can be used from the bridge without
 * dragging in a bucket dependency.
 */
export async function renderBlurredPreview(opts: BlurPreviewOptions): Promise<Buffer> {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setViewport({
      width: VIEWPORT_WIDTH,
      height: VIEWPORT_HEIGHT,
      deviceScaleFactor: DEVICE_SCALE,
    });
    // ⚠️ DASHBOARD PATCH: upstream passes `waitUntil: 'networkidle0'`. Current
    // puppeteer-core TYPE-EXCLUDES networkidle0/networkidle2 from setContent
    // (SetContentWaitForOptions), because there is no navigation for a network
    // to go idle around — it never meant anything here. 'load' still waits for
    // subresources, and the REAL font guard is the fonts.ready wait below,
    // which is unchanged. The site carries the same latent issue and simply has
    // not reinstalled past the narrowing yet.
    await page.setContent(opts.html, { waitUntil: 'load', timeout: 30_000 });

    // Block until web fonts are ready. Without this Arabic paints in a fallback
    // face for the first frame and the screenshot ships unshaped glyphs — the
    // exact bug that pushed PDF rendering off @react-pdf onto Chromium.
    await page.evaluate(async () => {
      await (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready;
    });

    await page.evaluate(overlayScript(CLEAR_FRACTION, opts.language || 'ar', opts.priceEgp));

    // Trim the empty tail of the page.
    //
    // Found by rendering this and LOOKING at it. A typical Egyptian CV — two
    // jobs, one degree, a handful of skills — fills a little over half an A4
    // page, so screenshotting the full viewport produced a teaser whose bottom
    // third was blank white. On a phone that reads as "there is nothing behind
    // the paywall": the customer is being asked for 150 EGP and the evidence on
    // screen is empty space. Cropping to where the content actually ends makes
    // the locked region look as dense as it really is.
    //
    // The floor keeps this honest in the other direction — never crop above the
    // unlock band, and never below a readable minimum.
    const contentBottom = await page.evaluate((minPx: number) => {
      const wrap = document.getElementById('__cv_blur');
      const nodes = wrap ? Array.from(wrap.querySelectorAll('*')) : [];
      let bottom = 0;
      for (const el of nodes) {
        const r = (el as HTMLElement).getBoundingClientRect();
        // Ignore zero-size and off-screen nodes; a stray absolutely-positioned
        // decoration must not drag the crop back down to full height.
        if (r.height > 0 && r.width > 0 && r.bottom > bottom) bottom = r.bottom;
      }
      return Math.max(bottom + 32, minPx);
    }, VIEWPORT_HEIGHT * (CLEAR_FRACTION + 0.28));

    const clipHeight = Math.min(VIEWPORT_HEIGHT, Math.ceil(contentBottom));

    // JPEG, not PNG: at 2× device scale a full-page PNG runs 1-2 MB, and this
    // travels to the dashboard base64-encoded inside a JSON response (+33%),
    // which pushes a serverless response toward its size ceiling. The blurred
    // two-thirds compress extremely well, and WhatsApp re-encodes the image on
    // delivery anyway — lossless buys nothing here.
    //
    // Clipped to the viewport width and the measured height — never `fullPage`,
    // which would stretch a three-page CV into a tall strip where the "clear
    // third" is most of page one and nothing else.
    const shot = await page.screenshot({
      type: 'jpeg',
      quality: 82,
      fullPage: false,
      clip: { x: 0, y: 0, width: VIEWPORT_WIDTH, height: clipHeight },
    });
    return Buffer.from(shot);
  } finally {
    await browser.close().catch(() => {});
  }
}

/**
 * Render the clean, paid PDF — no blur, no overlay, no watermark.
 *
 * Lives beside the teaser deliberately: the two must stay symmetrical. Any
 * change to how the funnel renders a CV should be visible in one file, so the
 * paid file can never silently drift from what the client was shown.
 */
export async function renderCleanPdf(html: string): Promise<Buffer> {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    // DASHBOARD PATCH — same setContent narrowing as above; fonts.ready below
    // is the guard that actually matters.
    await page.setContent(html, { waitUntil: 'load', timeout: 30_000 });
    await page.evaluate(async () => {
      await (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready;
    });
    const pdf = await page.pdf({
      printBackground: true,
      // The CSS @page size (set by wrapCvHtml from the document's own page
      // settings) wins — hardcoding A4 here would silently resize a Letter CV.
      preferCSSPageSize: true,
    });
    return Buffer.from(pdf);
  } finally {
    await browser.close().catch(() => {});
  }
}
