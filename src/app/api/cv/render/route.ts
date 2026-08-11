/**
 * POST /api/cv/render — Profile + Document → a real PDF, rendered in-house.
 *
 * This is the dashboard's own render backend. It exists because the dashboard
 * had NO way to produce a genuine CV: the only PDF capability in the repo is
 * jspdf + html2canvas, which rasterises the page into an image. An image has no
 * text layer, so an applicant tracking system extracts nothing from it — an
 * "ATS CV" produced that way is unreadable by the exact software it is named
 * after. That is not a quality gap, it is a broken product.
 *
 * ENGINE: the CV is server-rendered to HTML by the SAME React component tree
 * that draws the on-screen preview (src/lib/cv-v2/render), then printed by
 * headless Chromium. Two consequences, both load-bearing:
 *
 *   1. Arabic shapes correctly. The browser's text engine does bidi and
 *      cursive joining properly; PDF-primitive renderers do not (react-pdf's
 *      Arabic ligature bug is still open upstream). This is why the site
 *      migrated off react-pdf onto Chromium, and why we inherit that choice
 *      rather than re-litigate it.
 *   2. The PDF cannot drift from the preview, because there is only one
 *      renderer. What the moderator approves on screen is what the client gets.
 *
 * NOT a copy of the site's /api/cv-v2/render-pdf: that route is the paid
 * consumer export path and is ~70% entitlement logic (watermark tiers, template
 * paywall, a 3-download lifetime cap, per-CV unlocks). None of that applies to
 * a moderator producing a CV the client already bought through a human. We call
 * `buildCvHtml`, which the site extracted for exactly this reason.
 */

import { NextRequest, NextResponse } from 'next/server';
// Used only by the ?debug=1 payload, to report which React the server graph
// actually got — the exact mismatch that broke the first production render.
import React from 'react';
import { requireStaff } from '@/lib/api-auth';
import { ProfileSchema, DocumentSchema } from '@/lib/cv-v2/schema';
import { buildCvHtml } from '@/lib/cv-v2/render/build-cv-html';
import { launchCvBrowser } from '@/lib/cv-v2/render/launch-browser';
import { resolvePageSettings } from '@/lib/cv-v2/tokens';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * A CV profile + document is a few KB. Anything past this is not a CV, and
 * checking the header costs nothing compared to booting Chromium for it.
 */
const MAX_BODY_BYTES = 1_000_000;

export async function POST(req: NextRequest) {
  const op = await requireStaff(req);
  if (op instanceof NextResponse) return op;

  if (Number(req.headers.get('content-length') || 0) > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'payload_too_large' }, { status: 413 });
  }

  let body: { profile?: unknown; document?: unknown; language?: unknown; atsMode?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'bad_json' }, { status: 400 });
  }

  const profileParsed = ProfileSchema.safeParse(body.profile);
  if (!profileParsed.success) {
    return NextResponse.json(
      { error: 'invalid_profile', details: profileParsed.error.flatten() },
      { status: 400 },
    );
  }
  const documentParsed = DocumentSchema.safeParse(body.document);
  if (!documentParsed.success) {
    return NextResponse.json(
      { error: 'invalid_document', details: documentParsed.error.flatten() },
      { status: 400 },
    );
  }

  const profile = profileParsed.data;
  /**
   * NEVER name this `document`.
   *
   * A local called `document` shadows the browser global inside every
   * `page.evaluate` callback in this file — and the callback is SERIALISED and
   * shipped to Chromium, where the local does not exist. TypeScript is no help:
   * `document.fonts` type-checks happily against a cast of the local, so the
   * mistake is invisible in the editor, invisible at build time, and invisible
   * in dev. It appears only in a minified production bundle, where terser had
   * renamed the local to a single letter, as:
   *     {"error":"render_failed","detail":"m is not defined"}
   */
  const cvDoc = documentParsed.data;

  // Mirror CvDocument's own default EXACTLY: a bilingual document with no
  // explicit language resolves to Arabic. Falling to English here instead would
  // print a different language than the preview showed.
  const docLang: 'ar' | 'en' = cvDoc.language === 'bilingual' ? 'ar' : cvDoc.language;
  const language: 'ar' | 'en' =
    body.language === 'ar' || body.language === 'en' ? body.language : docLang || 'ar';

  /**
   * How far the render got before it threw.
   *
   * Every stage below can fail with a message that names no stage — a bundling
   * ReferenceError, a Chromium spawn failure and a font read error all surface
   * as one bare sentence. Knowing WHICH step was in flight turns that into a
   * located bug.
   */
  const stage: string[] = [];

  try {
    // Used ONLY to resolve the watermark logo — the fonts do not come from
    // here. They are embedded as data: URIs (render/fonts-server.ts) precisely
    // so that nothing about this render depends on a reachable, correctly-
    // configured origin. Do not "restore" URL-based fonts on the strength of
    // this argument existing: over HTTP they are CORS-blocked under
    // page.setContent and fall back silently to tofu on any host without system
    // fonts. Reproduce with GATE_NO_CORS=1 npx tsx scripts/cv-gate.ts.
    const origin = req.nextUrl.origin;

    stage.push('build-html');
    const html = await buildCvHtml({ profile, document: cvDoc, language, watermark: false, origin });
    stage.push(`html:${html.length}b fonts-inlined:${html.includes('data:font/ttf;base64,')}`);

    // BLANK-RENDER GUARD.
    //
    // A structurally valid Document with no blocks renders a perfectly valid,
    // perfectly EMPTY sheet: the markup parses, the screenshot succeeds, every
    // error path stays quiet, and the client receives a blank page. The site
    // shipped exactly that bug once. So ask the question no other step asks —
    // is there actually a CV in here?
    const name = (profile.fullName?.ar || profile.fullName?.en || '').trim();
    // renderToStaticMarkup ESCAPES its output, so a name containing & < > "
    // ("Ahmed & Co", "O'Brien <consultant>") never appears verbatim. Comparing
    // raw text alone would declare those perfectly good CVs empty.
    const escaped = name
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
    if (cvDoc.blocks.length === 0 || (name.length > 2 && !html.includes(name) && !html.includes(escaped))) {
      return NextResponse.json(
        { error: 'render_would_be_blank', detail: `blocks=${cvDoc.blocks.length}` },
        { status: 422 },
      );
    }

    const pageSettings = resolvePageSettings(cvDoc.theme);
    stage.push('launch-browser');
    const browser = await launchCvBrowser();
    stage.push('browser-up');
    let pdf: Buffer;
    try {
      const page = await browser.newPage();
      // 'load' (not networkidle0): setContent has no navigation for a network
      // to go idle around. The real guard is fonts.ready immediately below.
      await page.setContent(html, { waitUntil: 'load', timeout: 30_000 });
      // Block until the web fonts have actually loaded. Without this, Arabic
      // paints in a fallback face for the first frame and the PDF ships
      // unshaped, disconnected glyphs.
      //
      // Passed as a STRING, not a closure, and that is deliberate. A closure
      // handed to page.evaluate is serialised with Function.prototype.toString
      // and re-parsed inside Chromium — so it is not really code that runs
      // here, it is a payload. Anything the bundler does to it travels with it:
      // identifier renaming, helper injection, scope hoisting. A string has no
      // identifiers for a bundler to touch, so this cannot regress the way the
      // closure version did.
      //
      // `.then(() => true)` because the raw promise resolves to a FontFaceSet,
      // which is not structured-cloneable back across the CDP boundary.
      await page.evaluate('document.fonts.ready.then(() => true)');
      const data = await page.pdf({
        format: pageSettings.sizeKey === 'letter' ? 'Letter' : 'A4',
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: false,
        // Margins are owned entirely by the CSS @page rules wrapCvHtml emits.
        // Puppeteer's `margin` option would OVERPOWER those rules, so setting
        // it to zero here is what lets the stylesheet win — not an absence of
        // margins.
        margin: { top: '0', bottom: '0', left: '0', right: '0' },
      });
      pdf = Buffer.from(data);
      stage.push(`pdf:${pdf.length}b`);
    } finally {
      // A leaked Chromium survives into the next invocation on a warm
      // serverless container and eventually exhausts its memory.
      await browser.close().catch(() => {});
    }

    return new NextResponse(new Uint8Array(pdf), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Length': String(pdf.length),
        'Cache-Control': 'private, no-store',
        'Content-Disposition': `inline; filename="cv-${cvDoc.preset}-${language}.pdf"`,
      },
    });
  } catch (e) {
    console.error('[cv render] failed', e);
    const detail = e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300);

    // `?debug=1` adds the stack and the progress markers.
    //
    // Safe to expose: this route is already behind requireStaff, so the reader
    // is an authenticated employee, and a stack from our own server is strictly
    // less sensitive than the client CVs this same route renders. It exists
    // because production render failures are otherwise a single unlocatable
    // sentence ("m is not defined") — `vercel logs` only streams live, so
    // reproducing means catching the error as it happens, which is not a
    // debugging workflow anyone can rely on.
    if (req.nextUrl.searchParams.get('debug') === '1') {
      return NextResponse.json(
        {
          error: 'render_failed',
          detail,
          name: e instanceof Error ? e.name : typeof e,
          stack: e instanceof Error ? (e.stack || '').split('\n').slice(0, 18) : [],
          stage,
          env: {
            node: process.version,
            platform: process.platform,
            serverless: !!process.env.AWS_LAMBDA_FUNCTION_NAME,
            reactElementSymbol: String(
              (React.createElement('i', null) as unknown as { $$typeof?: symbol }).$$typeof,
            ),
          },
        },
        { status: 500 },
      );
    }
    return NextResponse.json({ error: 'render_failed', detail }, { status: 500 });
  }
}
