/**
 * cv-v2 free-text import — accept a raw description blob from the user
 * ("write about yourself in plain text") and return a Partial<Profile>
 * via the same AI flow that powers PDF import.
 *
 * This mirrors /api/cv-v2/import-pdf but skips the file-handling layer:
 *  - JSON body { text, language } instead of multipart.
 *  - No magic-byte sniff / pdf-parse fallback — the text is already plain.
 *  - Same auth, feature gate (`pdf_import`), rate limit, AI quota path.
 *
 * Why share the `pdf_import` entitlement instead of adding a new one?
 * Both flows fire ONE Gemini call to produce a structured CV. The user
 * pays for "AI-assisted import"; whether the bytes arrived as a PDF or
 * as a paragraph doesn't change the cost or value. Keeping one flag keeps
 * the paywall messaging coherent.
 */

import { NextRequest, NextResponse } from 'next/server';
import { structureCVFromPDFText } from '@/ai/flows/cv-from-pdf-text';
import { mapPdfToProfile } from '@/lib/cv-v2/import/map-pdf-to-profile';
import { PDF_IMPORT_ERRORS } from '@/services/cv-import/types';
import { adminAuth } from '@/firebase/admin-config';
import { logger } from '@/lib/utils/logger';
import {
  loadEntitlementServer,
  consumeAiQuota,
  refundAiQuota,
} from '@/services/cv-v2-entitlements-server';
import { isFeatureAllowed } from '@/lib/cv-v2/entitlements/schema';
import {
  checkRateLimit,
  getClientIp,
  getRateLimitIdentifier,
  formatTimeRemaining,
  RateLimitPresets,
} from '@/middleware/rate-limiter';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** Hard cap on the pasted text — same spirit as PDF MAX_BYTES, just smaller. */
const MAX_TEXT_CHARS = 20_000;
const MIN_TEXT_CHARS = 40;

export async function POST(req: NextRequest) {
  let uid: string | null = null;
  let quotaConsumed = false;
  try {
    const authHeader = req.headers.get('authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return NextResponse.json({ error: { code: 'AUTH_REQUIRED', ...PDF_IMPORT_ERRORS.NO_TEXT } }, { status: 401 });
    }
    try {
      const decoded = await adminAuth.verifyIdToken(authHeader.replace('Bearer ', ''));
      uid = decoded.uid;
    } catch {
      return NextResponse.json({ error: { code: 'AUTH_REQUIRED', ...PDF_IMPORT_ERRORS.NO_TEXT } }, { status: 401 });
    }

    const ent = await loadEntitlementServer(uid);
    if (!isFeatureAllowed(ent, 'pdf_import')) {
      return NextResponse.json({ error: { code: 'FEATURE_LOCKED' } }, { status: 403 });
    }

    const ip = getClientIp(req.headers);
    const rl = await checkRateLimit(
      getRateLimitIdentifier(uid, ip, 'userId') + ':cv_v2_import',
      RateLimitPresets.AI_GENERATION,
    );
    if (!rl.allowed) {
      return NextResponse.json(
        { error: { code: 'RATE_LIMITED', message: rl.message, retryAfter: formatTimeRemaining(rl.resetTime) } },
        { status: 429 },
      );
    }

    let body: { text?: unknown; language?: unknown };
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: { code: 'BAD_BODY', ...PDF_IMPORT_ERRORS.NO_TEXT } }, { status: 400 });
    }

    const text = typeof body.text === 'string' ? body.text.trim() : '';
    const language = body.language === 'ar' ? 'ar' : 'en';

    if (text.length < MIN_TEXT_CHARS) {
      return NextResponse.json(
        { error: { code: 'TOO_SHORT', ...PDF_IMPORT_ERRORS.TOO_SHORT } },
        { status: 400 },
      );
    }
    if (text.length > MAX_TEXT_CHARS) {
      return NextResponse.json(
        { error: { code: 'TOO_LARGE', ...PDF_IMPORT_ERRORS.TOO_SHORT } },
        { status: 413 },
      );
    }

    const q = await consumeAiQuota(uid);
    if (!q.allowed) {
      return NextResponse.json(
        { error: { code: 'QUOTA_EXCEEDED', used: q.used, limit: q.limit, tier: q.tier } },
        { status: 402 },
      );
    }
    quotaConsumed = true;

    const ai = await structureCVFromPDFText({
      cvText: text,
      language,
      source: 'generic',
    });

    const hasAnyContent =
      !!ai.fullName ||
      (ai.experiences?.length ?? 0) > 0 ||
      (ai.education?.length ?? 0) > 0 ||
      (ai.skills?.length ?? 0) > 0 ||
      !!ai.summary;
    if (ai.confidence <= 0 && !hasAnyContent) {
      return NextResponse.json({ error: { code: 'NOT_A_CV', ...PDF_IMPORT_ERRORS.NOT_A_CV } }, { status: 400 });
    }

    const profile = mapPdfToProfile(ai);

    return NextResponse.json({
      profile,
      confidence: ai.confidence,
      unmappedSections: ai.unmappedSections,
      extractor: 'text',
      detectedSource: 'generic',
    });
  } catch (e) {
    if (uid && quotaConsumed) {
      await refundAiQuota(uid).catch(() => {});
    }
    logger.error('[cv-v2 import-text] failed', e);
    return NextResponse.json(
      { error: { code: 'AI_FAILED', messageAr: PDF_IMPORT_ERRORS.AI_FAILED.messageAr } },
      { status: 500 },
    );
  }
}
