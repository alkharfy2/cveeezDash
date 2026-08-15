/**
 * /api/cv-v2/export-docx — POST { profile, document, language? }
 *
 * Generates a Word .docx file from the user's Profile + Document and
 * streams it back as a binary download. Pairs with the existing
 * /api/cv-v2/render-pdf route — same auth + rate limit + entitlement
 * pattern, just a different output format.
 *
 * Why DOCX matters: ATS systems parse .docx significantly better than
 * PDFs (Jobscan 2026 reports 98% DOCX parse vs 92% PDF). Some Saudi
 * government and Aramco contractor portals require .doc/.docx
 * specifically. Without this route users had to copy-paste from the
 * PDF into Word, which ate formatting and added zero-width characters.
 *
 * Free tier: 1 export/day (the daily quota is the actual gate;
 * docx_export feature flag is unlocked for Free at the schema layer).
 * Pro+: unlimited.
 */

import { NextRequest, NextResponse } from 'next/server';
import { ProfileSchema, DocumentSchema } from '@/lib/cv-v2/schema';
import { buildCvDocx } from '@/lib/cv-v2/render/docx/build-cv-docx';
import type { Profile, Document as CvDoc } from '@/lib/cv-v2';
import { adminAuth } from '@/firebase/admin-config';
import { logger } from '@/lib/utils/logger';
import {
  loadEntitlementServer,
  consumeDownload,
  refundDownload,
  verifyCvUnlock,
} from '@/services/cv-v2-entitlements-server';
import { isFeatureAllowed } from '@/lib/cv-v2/entitlements/schema';
import {
  checkRateLimit,
  getClientIp,
  getRateLimitIdentifier,
  formatTimeRemaining,
} from '@/middleware/rate-limiter';

export const runtime = 'nodejs';
export const maxDuration = 30;

interface RequestBody {
  profile?: unknown;
  document?: unknown;
  language?: 'ar' | 'en';
  /** Firestore id of the CV — honored for the 50 EGP single-CV unlock (clean,
   *  uncapped DOCX of that one CV), symmetric with render-pdf. */
  cvDocId?: string;
}

/**
 * Custom rate-limit preset for DOCX export:
 *   - Free tier: 1 export per 24 hours (24h window, max 1)
 *   - Pro+: 50 per hour (no real practical cap; high enough to be
 *     invisible during normal use, low enough to mitigate abuse if
 *     a Pro account leaks)
 *
 * The Free preset is the actual paywall — the docx_export feature
 * flag is unlocked for Free in the entitlement schema (so users see
 * the button); the daily limit nudges them toward Pro after their
 * first export of the day.
 */
const RATE_LIMITS = {
  FREE: { maxRequests: 1, windowMs: 24 * 60 * 60 * 1000, identifierType: 'userId' as const },
  PRO: { maxRequests: 50, windowMs: 60 * 60 * 1000, identifierType: 'userId' as const },
};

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

    // ── Entitlement feature gate ──
    const ent = await loadEntitlementServer(uid);
    if (!isFeatureAllowed(ent, 'docx_export')) {
      return NextResponse.json({ error: 'feature_locked' }, { status: 403 });
    }
    const isPaid = ent.tier === 'pro' || ent.tier === 'business';

    // ── Body validation ──
    // Validate the payload BEFORE charging the rate limit so a malformed or
    // oversized body can't burn a Free user's 1/day docx slot.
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
    const language: 'ar' | 'en' =
      (body.language || (doc.language === 'bilingual' ? 'ar' : doc.language) || 'en') as 'ar' | 'en';

    // ── Per-CV unlock (50 EGP) — symmetric with render-pdf ──
    // A paid single-CV unlock lifts the Free 1/day rate limit AND the shared
    // 3-download cap for THIS CV. SERVER-AUTHORITATIVE binding (F1): the
    // stored users/{uid}/cv-v2-documents/{cvDocId} must exist and the posted
    // payload's preset must match it — the old client-only id check let one
    // unlock clean-export arbitrary content forever. Still no AI.
    const unlockVerdict = await verifyCvUnlock(uid, body.cvDocId, {
      id: doc.id,
      preset: doc.preset,
    });
    if (unlockVerdict.reason === 'doc_missing' && ent.features.pdf_no_watermark !== true) {
      return NextResponse.json({ error: 'cv_unlock_invalid' }, { status: 403 });
    }
    const cvUnlocked = unlockVerdict.unlocked;

    // ── Tier-driven rate limit (only after the request is known valid) ──
    const preset = isPaid || cvUnlocked ? RATE_LIMITS.PRO : RATE_LIMITS.FREE;
    const ip = getClientIp(req.headers);
    const rl = await checkRateLimit(
      getRateLimitIdentifier(uid, ip, 'userId') + ':cv_v2_docx_export',
      preset,
    );
    if (!rl.allowed) {
      // Free user hit their 1/day. Return a clear message that points
      // to the upgrade path — the toolbar shows it as a friendly
      // "Upgrade for unlimited" CTA.
      return NextResponse.json(
        {
          error: 'rate_limited',
          retryAfter: formatTimeRemaining(rl.resetTime),
          isFree: !isPaid,
        },
        { status: 429 },
      );
    }

    // ── Free-tier 3-download lifetime cap ──
    // Atomic check-and-increment on the shared download counter so PDF +
    // DOCX exports share one allowance (a user who downloads PDF + DOCX
    // burns 2 of their 3, which is what the owner intended). Pro/Business
    // (limit: -1) skip the write and always pass.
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

    // ── Server-authoritative watermark (F4 — parity with render-pdf) ──
    // Free tier gets a small repeating footer line in the .docx unless this
    // specific CV was unlocked; Pro/Business export clean. Never trusted from
    // the request body.
    const showWatermark = ent.features.pdf_no_watermark !== true && !cvUnlocked;

    // ── Build the .docx ──
    let buffer: Buffer;
    try {
      buffer = await buildCvDocx(profile, doc, language, { watermark: showWatermark });
    } catch (buildErr) {
      if (!cvUnlocked) await refundDownload(uid);
      throw buildErr;
    }

    // Filename mirrors the PDF convention "<fullName>-<preset>-<lang>" (F17 —
    // Word used to download as a generic "cv-CV.docx"). Same slug rule the
    // editor Toolbar applies to the PDF name: keep letters/digits (any
    // script), collapse whitespace to dashes. The plain filename= parameter
    // gets an ASCII-only fallback; the RFC-5987 filename* carries the real
    // (possibly Arabic) name for modern browsers.
    const rawName = profile.fullName[language] || profile.fullName.en || profile.fullName.ar || 'cv';
    const slug =
      rawName
        .replace(/[^\p{L}\p{N}\s-]/gu, '')
        .trim()
        .replace(/\s+/g, '-')
        .slice(0, 60) || 'cv';
    const baseName = `${slug}-${doc.preset}-${language}`;
    const asciiBase =
      baseName
        .replace(/[^a-zA-Z0-9-]+/g, '-')
        .replace(/-{2,}/g, '-')
        .replace(/^-+|-+$/g, '') || `cv-${doc.preset}-${language}`;
    const utf8Name = encodeURIComponent(`${baseName}.docx`);

    logger.info('[cv-v2 export-docx] generated', { uid, tier: ent.tier, lang: language });

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type':
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'Content-Disposition': `attachment; filename="${asciiBase}.docx"; filename*=UTF-8''${utf8Name}`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    logger.error('[cv-v2 export-docx] failed', e);
    return NextResponse.json({ error: 'export_failed' }, { status: 500 });
  }
}
