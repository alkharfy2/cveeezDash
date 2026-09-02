/**
 * Server-side cover-letter PDF rendering for cv-v2.
 *
 * POST { profile, letter, language?, targetCompany? } with a Firebase ID token
 * (Bearer). Used by the editor's CoverLetterPanel and /cv-v2/my-cover-letters.
 *
 * Engine: mirrors render-pdf/route.ts. CoverLetterDocument is rendered to HTML
 * (the same DOM primitives the CV uses) and printed by headless Chromium. This
 * is what fixes Arabic shaping — the browser's text engine joins Arabic
 * correctly, unlike @react-pdf, which produced INVALID cover-letter PDFs via
 * PDFDownloadLink.
 *
 * Security:
 *   - Auth is REQUIRED (Firebase ID token).
 *   - The watermark is SERVER-AUTHORITATIVE: decided from the caller's
 *     entitlement (`pdf_no_watermark`), never from the request body, and drawn
 *     by wrapCvHtml as a position:fixed corner badge that Chromium repeats on
 *     every page.
 *   - Rate limited + oversized-payload guard (rendering is CPU-heavy).
 */

import { NextRequest, NextResponse } from 'next/server';
import React from 'react';
import puppeteerCore from 'puppeteer-core';
import chromium from '@sparticuz/chromium';
import { CoverLetterDocument } from '@/lib/cv-v2/render/CoverLetterDocument';

/**
 * Launch a headless browser that works BOTH locally and on Vercel.
 * Vercel/Lambda has no system Chromium, so the full `puppeteer` (with its
 * bundled download) fails there with render_failed. On serverless we use
 * puppeteer-core + @sparticuz/chromium (a Lambda-compatible Chromium);
 * locally we use the full puppeteer build.
 */
async function launchBrowser() {
  const isServerless = !!process.env.VERCEL || !!process.env.AWS_LAMBDA_FUNCTION_NAME;
  if (isServerless) {
    return puppeteerCore.launch({
      args: [...chromium.args, '--font-render-hinting=none'],
      executablePath: await chromium.executablePath(),
      headless: true,
    });
  }
  const { default: puppeteer } = await import('puppeteer');
  return puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--font-render-hinting=none'],
  });
}
import { wrapCvHtml } from '@/lib/cv-v2/render/cv-html';
import { loadStaticMarkupRenderer } from '@/lib/cv-v2/render/static-markup';
import { ProfileSchema } from '@/lib/cv-v2/schema';
import type { Profile } from '@/lib/cv-v2';
import { adminAuth } from '@/firebase/admin-config';
import { logger } from '@/lib/utils/logger';
import { loadEntitlementServer } from '@/services/cv-v2-entitlements-server';
import {
  checkRateLimit,
  getClientIp,
  getRateLimitIdentifier,
  formatTimeRemaining,
  RateLimitPresets,
} from '@/middleware/rate-limiter';

export const runtime = 'nodejs';
export const maxDuration = 60;

interface RequestBody {
  profile?: unknown;
  letter?: unknown;
  language?: 'ar' | 'en';
  targetCompany?: { ar?: string; en?: string };
}

export async function POST(req: NextRequest) {
  try {
    // ── Auth ──
    const authHeader = req.headers.get('authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return NextResponse.json({ error: 'auth_required' }, { status: 401 });
    }
    let uid: string;
    try {
      const decoded = await adminAuth.verifyIdToken(authHeader.replace('Bearer ', ''));
      uid = decoded.uid;
    } catch {
      return NextResponse.json({ error: 'invalid_token' }, { status: 401 });
    }

    // ── Rate limit (CPU-heavy op) ──
    const ip = getClientIp(req.headers);
    const rl = await checkRateLimit(
      getRateLimitIdentifier(uid, ip, 'userId') + ':cv_v2_cover_letter_render',
      RateLimitPresets.AI_EDIT,
    );
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'rate_limited', retryAfter: formatTimeRemaining(rl.resetTime) },
        { status: 429 },
      );
    }

    // Reject oversized payloads up front (cheap header check before we buffer
    // and parse JSON) — a profile + letter is a few KB; anything past 1 MB is
    // abuse and would only waste render CPU.
    const contentLength = Number(req.headers.get('content-length') || 0);
    if (contentLength > 1_000_000) {
      return NextResponse.json({ error: 'payload_too_large' }, { status: 413 });
    }

    const body = (await req.json()) as RequestBody;
    if (!body.profile || typeof body.letter !== 'string') {
      return NextResponse.json(
        { error: 'profile and letter are required' },
        { status: 400 },
      );
    }

    const profileParsed = ProfileSchema.safeParse(body.profile);
    if (!profileParsed.success) {
      return NextResponse.json(
        { error: 'invalid profile', details: profileParsed.error.flatten() },
        { status: 400 },
      );
    }

    const profile: Profile = profileParsed.data;
    const letter = body.letter;
    const lang: 'ar' | 'en' = body.language === 'ar' ? 'ar' : 'en';
    const targetCompany = body.targetCompany
      ? { ar: body.targetCompany.ar ?? '', en: body.targetCompany.en ?? '' }
      : undefined;

    // ── Server-authoritative watermark ──
    // Free tier (no `pdf_no_watermark`) always gets the footer watermark. The
    // client cannot turn this off via the request body anymore.
    const ent = await loadEntitlementServer(uid);
    const showWatermark = ent.features.pdf_no_watermark !== true;

    const origin = req.nextUrl.origin;
    /**
     * Load a react-dom/server that speaks the SAME element dialect as the React
     * that builds the tree below — see loadStaticMarkupRenderer's own note.
     *
     * This route used to hardcode the computed `react-dom/server` specifier,
     * which under a built Next app resolves node_modules' React 18 renderer
     * while the app graph's React is Next's vendored 19. React 19 stamps
     * elements `Symbol.for('react.transitional.element')`, React 18 expects
     * `Symbol.for('react.element')`, so every element was rejected and the
     * route answered 500 with the detail the panel then displayed verbatim:
     * "Objects are not valid as a React child (found: object with keys
     * {$$typeof, type, key, ref, props})". That is why cover-letter PDF
     * download was dead in production while the CV PDF (which already used the
     * shared loader) worked.
     */
    const { renderToStaticMarkup } = await loadStaticMarkupRenderer();
    // Watermark is drawn by wrapCvHtml as a position:fixed corner badge, which
    // Chromium print mode repeats on every page. We pass showWatermark:false to
    // CoverLetterDocument so its inner tree doesn't draw its own (legacy)
    // watermark — the HTML shell owns it now.
    const bodyMarkup = renderToStaticMarkup(
      React.createElement(CoverLetterDocument, {
        profile,
        letter,
        language: lang,
        targetCompany,
        showWatermark: false,
      }),
    );
    const html = wrapCvHtml(bodyMarkup, {
      language: lang,
      origin,
      watermark: showWatermark,
      firstPageBleeds: false,
    });

    const browser = await launchBrowser();
    let buffer: Buffer;
    try {
      const page = await browser.newPage();
      // DASHBOARD PATCH: current puppeteer-core TYPE-EXCLUDES networkidle0 from
      // setContent — there is no navigation for a network to go idle around, so it
      // never meant anything here. The real font guard is the fonts.ready wait
      // immediately below, which is unchanged.
      await page.setContent(html, { waitUntil: 'load', timeout: 30_000 });
      // Block until web fonts are actually ready, else Arabic falls back to a
      // default face for the first paint and the PDF ships unshaped glyphs.
      await page.evaluate(async () => {
        await (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready;
      });
      const pdfData = await page.pdf({
        format: 'A4',
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: false,
        margin: { top: '0', bottom: '0', left: '0', right: '0' },
      });
      buffer = Buffer.from(pdfData);
    } finally {
      await browser.close();
    }

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Length': String(buffer.length),
        'Cache-Control': 'private, no-cache',
        'Content-Disposition': `attachment; filename="cover-letter-${lang}.pdf"`,
      },
    });
  } catch (e) {
    logger.error('[cv-v2 export-cover-letter] failed', e);
    const detail = e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300);
    return NextResponse.json({ error: 'render_failed', detail }, { status: 500 });
  }
}
