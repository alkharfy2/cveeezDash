/**
 * Server-side PDF rendering for cv-v2.
 *
 * POST { profile, document, language? } with a Firebase ID token (Bearer).
 * Used by the editor's Download button + Bulk Export.
 *
 * Engine: the CV is rendered to HTML (same component tree as the live
 * preview) and printed by headless Chromium. This is what fixes Arabic
 * shaping (bug B) — the browser's text engine joins Arabic correctly, unlike
 * @react-pdf — and guarantees the PDF matches the preview exactly.
 *
 * Security (Phase 0 hardening):
 *   - Auth is REQUIRED. Previously this was unauthenticated, which let anyone
 *     burn server CPU and — worse — pull a clean, watermark-free PDF by simply
 *     POSTing `showWatermark: false`, fully bypassing the Free-tier paywall.
 *   - The watermark is now SERVER-AUTHORITATIVE: it is decided from the
 *     caller's entitlement (`pdf_no_watermark`), never from the request body,
 *     and injected as a Chromium footer that repeats on every page.
 *   - Rate limited (rendering is CPU-heavy).
 */

import { NextRequest, NextResponse } from 'next/server';
import React from 'react';
import puppeteerCore from 'puppeteer-core';
import chromium from '@sparticuz/chromium';
import { CvDocument } from '@/lib/cv-v2';

/**
 * Launch a headless browser that works BOTH locally and on Vercel.
 * Vercel/Lambda has no system Chromium, so the full `puppeteer` (with its
 * bundled download) fails there with render_failed — that was the production
 * bug. On serverless we use puppeteer-core + @sparticuz/chromium (a
 * Lambda-compatible Chromium); locally we use the full puppeteer build.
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
import { resolvePageSettings, resolveTheme, MM_TO_PT } from '@/lib/cv-v2/tokens';
import { ProfileSchema, DocumentSchema } from '@/lib/cv-v2/schema';
import { isPaidPresetServer } from '@/services/cv-v2-template-meta-server';
import type { Profile, Document as CvDoc } from '@/lib/cv-v2';
import { adminAuth } from '@/firebase/admin-config';
import { logger } from '@/lib/utils/logger';
import {
  loadEntitlementServer,
  consumeDownload,
  refundDownload,
  verifyCvUnlock,
} from '@/services/cv-v2-entitlements-server';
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
  document?: unknown;
  language?: 'ar' | 'en';
  /**
   * ATS Mode — when true, visual-only renderings (skill bars/dots/
   * donut charts, future QR codes, etc.) revert to plain-text in the
   * rendered PDF so applicant tracking systems can extract the data.
   * Forwarded by the editor's Download button when the toolbar's
   * "ATS Mode" pill is on. Default false (visual mode).
   */
  atsMode?: boolean;
  /**
   * Firestore doc id of the CV being exported. When the user bought a 50 EGP
   * single-CV unlock for this id, the export is treated as Pro for THIS CV:
   * no watermark, no 3-download cap, any template allowed (still no AI).
   */
  cvDocId?: string;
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
      getRateLimitIdentifier(uid, ip, 'userId') + ':cv_v2_render',
      RateLimitPresets.AI_EDIT,
    );
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'rate_limited', retryAfter: formatTimeRemaining(rl.resetTime) },
        { status: 429 },
      );
    }

    // Reject oversized payloads up front (cheap header check before we buffer
    // and parse JSON) — a CV profile+document is a few KB; anything past 1 MB
    // is abuse and would only waste render CPU.
    const contentLength = Number(req.headers.get('content-length') || 0);
    if (contentLength > 1_000_000) {
      return NextResponse.json({ error: 'payload_too_large' }, { status: 413 });
    }

    const body = (await req.json()) as RequestBody;
    if (!body.profile || !body.document) {
      return NextResponse.json(
        { error: 'profile and document are required' },
        { status: 400 },
      );
    }

    const profileParsed = ProfileSchema.safeParse(body.profile);
    const documentParsed = DocumentSchema.safeParse(body.document);
    if (!profileParsed.success) {
      return NextResponse.json(
        { error: 'invalid profile', details: profileParsed.error.flatten() },
        { status: 400 },
      );
    }
    if (!documentParsed.success) {
      return NextResponse.json(
        { error: 'invalid document', details: documentParsed.error.flatten() },
        { status: 400 },
      );
    }

    const profile: Profile = profileParsed.data;
    const doc: CvDoc = documentParsed.data;
    // Default language mirrors the client rule EXACTLY (CvDocument): a
    // bilingual document with no explicit body.language resolves to 'ar' —
    // previously the route fell to 'en' while the client preview showed 'ar'.
    const docLang: 'ar' | 'en' = doc.language === 'bilingual' ? 'ar' : doc.language;
    const language: 'ar' | 'en' =
      body.language === 'ar' || body.language === 'en' ? body.language : docLang || 'en';

    // ── Per-CV unlock (50 EGP single-CV purchase) ──
    // If the user bought a one-off unlock for THIS CV, it exports like Pro:
    // clean (no watermark), any template, no download cap — but ONLY this CV,
    // and still no AI. Read from the doc id the editor forwards.
    const ent = await loadEntitlementServer(uid);
    // SERVER-AUTHORITATIVE binding (F1): the unlock applies only when the
    // stored users/{uid}/cv-v2-documents/{cvDocId} exists AND the posted
    // payload's preset matches the stored doc's preset — the old client-only
    // `doc.id === body.cvDocId` check let one 50 EGP unlock clean-export
    // arbitrary content (and paid templates) forever via devtools.
    const unlockVerdict = await verifyCvUnlock(uid, body.cvDocId, {
      id: doc.id,
      preset: doc.preset,
    });
    // An unlock purchased for a document that doesn't exist under this account
    // is a forged/stale claim — reject outright (unless the user's own tier
    // already grants clean exports, in which case the claim is irrelevant).
    if (unlockVerdict.reason === 'doc_missing' && ent.features.pdf_no_watermark !== true) {
      return NextResponse.json({ error: 'cv_unlock_invalid' }, { status: 403 });
    }
    const cvUnlocked = unlockVerdict.unlocked;

    // ── Server-authoritative watermark ──
    // Free tier (no `pdf_no_watermark`) always gets the footer watermark
    // UNLESS this specific CV is unlocked. The client cannot turn this off
    // via the request body.
    const showWatermark = ent.features.pdf_no_watermark !== true && !cvUnlocked;

    // ── Server-authoritative template paywall ──
    // A Pro-only template can be previewed by anyone (the live DOM preview is
    // client-side), but exporting its PDF requires the `premium_templates`
    // entitlement — or a per-CV unlock for this CV. Decided here, never
    // trusted from the client.
    if (
      (await isPaidPresetServer(doc.preset)) &&
      ent.features.premium_templates !== true &&
      !cvUnlocked
    ) {
      return NextResponse.json({ error: 'template_locked' }, { status: 403 });
    }

    // ── Free-tier 3-download lifetime cap ──
    // Atomic check-and-increment of the downloadsQuota counter. Returns
    // allowed=false when the user has already burned their 3 free
    // watermarked exports — we 402 with the consumer-facing payload so the
    // editor can show the "upgrade to keep downloading" modal. Pro/Business
    // (limit: -1) skip the write inside consumeDownload and always pass.
    // An unlocked CV skips the cap entirely (the user paid for unlimited
    // exports of THIS CV).
    const downloadCheck = cvUnlocked
      ? { allowed: true, used: 0, limit: -1, tier: ent.tier }
      : await consumeDownload(uid);
    if (!downloadCheck.allowed) {
      return NextResponse.json(
        {
          error: 'free_download_limit_exceeded',
          used: downloadCheck.used,
          limit: downloadCheck.limit,
          tier: downloadCheck.tier,
        },
        { status: 402 },
      );
    }

    const lang: 'ar' | 'en' = language === 'ar' ? 'ar' : 'en';
    const origin = req.nextUrl.origin;
    // Next's app bundler rejects `react-dom/server` anywhere it can statically
    // see it — including a literal dynamic import. A COMPUTED specifier can't
    // be traced by Turbopack, so this is the working escape hatch for
    // SSR-to-string inside a Node Route Handler (server-only, safe here).
    const rdsSpecifier = ['react-dom', 'server'].join('/');
    const { renderToStaticMarkup } = (await import(
      /* webpackIgnore: true */ /* turbopackIgnore: true */ rdsSpecifier
    )) as typeof import('react-dom/server');
    // Watermark is drawn by wrapCvHtml as a position:fixed corner badge,
    // which Chromium print mode repeats on every page. We pass
    // showWatermark:false to CvDocument so the inner React tree doesn't draw
    // its own (legacy) watermark — the HTML shell owns it now.
    const bodyMarkup = renderToStaticMarkup(
      React.createElement(CvDocument, {
        profile,
        document: doc,
        languageOverride: lang,
        showWatermark: false,
        // Honor the client's ATS Mode toggle. Defaults false so older
        // callers (legacy clients, bulk export) keep getting the visual
        // mode they expect.
        atsMode: body.atsMode === true,
      }),
    );
    // First-page bleed: when the document carries a wave/curve header
    // decoration, the wave is meant to touch the very top of the sheet
    // (the editor preview already shows it that way). The default
    // @page top margin would leave a white strip above the wave that
    // doesn't match the preview — wrapCvHtml's `firstPageBleeds` flag
    // strips the 14mm top margin from page 1 only when the doc actually
    // has a decoration to bleed.
    const docHeaderShape = doc.theme?.decorations?.headerShape;
    // Mirror CvDocument's hasHeaderDecoration exclusion EXACTLY: the bilingual
    // side-by-side layout draws no decoration band, AND ATS mode neutralizes the
    // header decoration (resolveTheme forces headerShape:'flat' + hasHeaderDecoration
    // gains !atsMode). Without the atsMode guard here, an ATS export of a wave/curve
    // template would strip page-1's top margin with no band to fill it → content
    // jammed against the sheet's top edge.
    const isAtsExport = body.atsMode === true;
    const firstPageBleeds =
      !isAtsExport &&
      doc.layout !== 'bilingual-side-by-side' &&
      !!docHeaderShape && docHeaderShape !== 'flat';
    // Page-level design (A3/A4): size + margins + background color come from the
    // SAME resolver the preview + resolveTheme use, so print matches preview. The
    // design watermark is rendered INSIDE bodyMarkup by CvDocument's tree — it
    // never flows through here and never touches the server `showWatermark` path.
    const pageSettings = resolvePageSettings(doc.theme);
    // Density-driven print margins (F7): with no explicit page-margin preset,
    // the PREVIEW pads the page from the resolved density spacing (compact
    // ≈8.5mm, comfortable ≈12.7mm, spacious ≈16.9mm) while print hardcoded a
    // flat 14mm — so page breaks landed differently than the preview showed.
    // Resolve the SAME theme the client resolves (including the bilingual
    // layout's forced compact density and fontScale-scaled rhythm) and convert
    // pt → mm. An explicit page-margin preset still wins on both sides (it
    // already overrides the preview padding inside resolveTheme).
    const themeForMargins =
      doc.layout === 'bilingual-side-by-side'
        ? { ...doc.theme, density: 'compact' as const }
        : doc.theme;
    const resolvedSpacing = resolveTheme(themeForMargins, doc.layout, isAtsExport).spacing;
    const marginTopMm = pageSettings.marginMm ?? resolvedSpacing.pageMarginTop / MM_TO_PT;
    const marginBottomBase = pageSettings.marginMm ?? resolvedSpacing.pageMarginBottom / MM_TO_PT;
    // The free-tier corner badge lives in the bottom margin (bottom:4mm, 8mm
    // tall) — floor the margin so compact density can't push content into it.
    const marginBottomMm = showWatermark ? Math.max(marginBottomBase, 12) : marginBottomBase;
    const html = wrapCvHtml(bodyMarkup, {
      language: lang,
      origin,
      watermark: showWatermark,
      firstPageBleeds,
      pageSize: pageSettings.cssSize,
      marginTopMm,
      marginBottomMm,
      pageBgColor: pageSettings.background?.color,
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
        // preferCSSPageSize below makes the CSS @page size win, but set format
        // defensively from the resolved size instead of hardcoding A4.
        format: pageSettings.sizeKey === 'letter' ? 'Letter' : 'A4',
        printBackground: true,
        preferCSSPageSize: true,
        // No header/footer template — the watermark is a position:fixed
        // element inside the body (drawn by wrapCvHtml), so it sits in the
        // bottom-right corner of every page instead of as a thin centred line.
        displayHeaderFooter: false,
        // Margins driven entirely by CSS @page rules in wrapCvHtml. This
        // is what lets `@page :first { margin-top: 0 }` actually fire when
        // the document has a wave/curve header — Puppeteer's `margin`
        // option would otherwise overpower the CSS rule and force a 14mm
        // top strip on page 1 above the decoration. Setting margin to
        // 0/0/0/0 here yields to the CSS, which keeps 14mm top/bottom on
        // pages 2+ and bleeds the first page when the document opts in.
        margin: { top: '0', bottom: '0', left: '0', right: '0' },
      });
      buffer = Buffer.from(pdfData);
    } catch (renderErr) {
      // Render failed AFTER we already consumed a download — give it back
      // so a transient Chromium failure doesn't burn one of the 3 free
      // attempts. Skip for unlocked CVs (no download was consumed). Best-
      // effort; never re-throws.
      if (!cvUnlocked) await refundDownload(uid);
      throw renderErr;
    } finally {
      await browser.close();
    }

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Length': String(buffer.length),
        'Cache-Control': 'private, no-cache',
        'Content-Disposition': `attachment; filename="cv-${doc.preset}-${language}.pdf"`,
      },
    });
  } catch (e) {
    logger.error('[cv-v2 render-pdf] failed', e);
    // Surface a short reason (message only, no stack) so a failed render is
    // diagnosable in production without server-log access.
    const detail = e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300);
    return NextResponse.json({ error: 'render_failed', detail }, { status: 500 });
  }
}

