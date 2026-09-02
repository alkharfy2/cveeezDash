/**
 * cv-v2 CV import — turn an uploaded PDF/image into a Partial<Profile>.
 *
 * TRANSPORT (rewritten 2026-07-20)
 * --------------------------------
 * The file no longer travels through this function. The browser uploads it
 * straight to Firebase Storage under `cv-v2/imports/{uid}/…` and POSTs only the
 * storage PATH as JSON; we read the bytes back with the Admin SDK and delete the
 * object when we're done.
 *
 * Why: Vercel caps a serverless request body at 4.5 MB, enforced at the edge
 * before this code runs. The old multipart path declared a 5 MB cap on both
 * client and server — i.e. a window of files that both sides "accepted" and the
 * platform silently killed, surfacing in the browser as the raw string
 * "Failed to fetch". Direct-to-Storage removes the ceiling entirely (a scanned
 * multi-page CV is routinely 8-12 MB) and drops the ~33 % base64 inflation.
 *
 * A legacy multipart path is kept for genuinely small files so an older client
 * (or a cached bundle mid-deploy) keeps working; it is now guarded by a real
 * Content-Length pre-check that returns a parseable JSON 413.
 *
 * PIPELINE
 *  1. Auth (Bearer) + feature gate (`pdf_import`) + rate limit.
 *  2. Resolve the bytes (storage path → Admin download, or legacy multipart).
 *  3. Validate size + real magic bytes (DoS / abuse guard).
 *  4. Consume AI quota, then send the FILE to the multimodal model.
 *  5. On multimodal failure, fall back to pdf-parse text — and mark the result
 *     DEGRADED so the user is told Arabic may be mangled instead of being shown
 *     garbage behind a green confidence badge.
 *  6. Reject an effectively-empty extraction with a refund.
 *  7. Map the flat AI output to cv-v2's bilingual Profile schema.
 *
 * Runtime is Node (pdf-parse + pdf2json + firebase-admin are Node-only).
 */

import { NextRequest, NextResponse } from 'next/server';
import { extractPDFText, looksLikeCV } from '@/services/cv-import/pdf-text-extractor';
import { structureCVFromPDFText } from '@/ai/flows/cv-from-pdf-text';
import { structureCVFromDocument } from '@/ai/flows/cv-from-document';
import { mapPdfToProfile, isExtractionEmpty } from '@/lib/cv-v2/import/map-pdf-to-profile';
import { isValidImportPath, MAX_IMPORT_BYTES } from '@/lib/cv-v2/import/storage-path';
import {
  readStagedImport,
  deleteStagedImport,
  StagedFileUnavailable,
} from '@/lib/cv-v2/import/server-storage';
import { contentLengthExceeds, VERCEL_SAFE_BODY_BYTES } from '@/lib/uploads/platform-limits';
import { PDF_IMPORT_ERRORS } from '@/services/cv-import/types';
import { detectLinkedInSource, LINKEDIN_HINTS } from '@/services/cv-import/linkedin-detector';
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

/**
 * TIMEOUT BUDGET — every number below is derived from this one.
 *
 * The route previously declared 60 s while the AI ladder could legitimately run
 * for 175-357 s, so a slow multimodal call was STRUCTURALLY guaranteed to be
 * killed by the platform — mid-flight, after the AI quota had been charged and
 * before the catch/refund path could run. The user paid a credit for a 504.
 *
 * Two things were wrong, and fixing only one left the symptom in place:
 *
 *  1. The ladder budgets the flows compute (`totalBudgetMs`) were passed to
 *     `runStructuredPrompt` and DISCARDED there — documented as "accepted and
 *     ignored". So "≤ 45 s" was never true of anything; the multimodal call ran
 *     under the shared 60 s primary ceiling plus two 25 s fallback attempts.
 *     The gateway now honours the number, so the arithmetic below is real.
 *  2. 60 s was Vercel HOBBY's hard maximum. This project is on Pro, where the
 *     ceiling is 300 s — the value this comment has always prescribed for it.
 *     Keeping 60 s meant a slow-but-working import was killed with no response
 *     at all, which the browser surfaces as a bare fetch TypeError and the
 *     panel shows as «ما قدرناش نوصل للخادم» — a network error message for
 *     something that was never a network problem.
 *
 *   maxDuration                                        300 s
 *   ├─ multimodal ladder (cv-from-document)   ≤ 45 s + ≤ 50 s cross-provider
 *   ├─ text-fallback ladder (cv-from-pdf-text) ≤ 25 s + ≤ 50 s cross-provider
 *   └─ storage download + pdf-parse + map + cleanup + refund   ~ headroom
 *
 * Both ladders stay env-tunable (CV_IMPORT_ATTEMPT_TIMEOUT_MS /
 * CV_IMPORT_TOTAL_BUDGET_MS, see cv-from-document.ts) — no logic change needed
 * to retune them.
 */
export const maxDuration = 300;

/**
 * Total wall-clock we allow ourselves before refusing to start the text
 * fallback.
 *
 * At 30 s against a 45 s multimodal budget this was unreachable BY
 * CONSTRUCTION: the only way to arrive here is for the multimodal path to have
 * failed, and failing on a timeout means at least 45 s have already gone. So
 * the text fallback — the whole reason a scanned or glyph-mangled PDF has a
 * second chance — could only ever run when the model failed FAST. Sized now
 * against the real 300 s ceiling, leaving room for the text ladder plus its own
 * cross-provider fallback.
 */
const FALLBACK_DEADLINE_MS = 180_000;

/** Magic-byte sniff → MIME, or null if it's not a supported CV file. */
function sniffFileType(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (
    buf.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buf.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

interface ResolvedUpload {
  buffer: Buffer;
  instructions?: string;
  language: 'ar' | 'en';
  /** Storage object to delete once we're finished (staged uploads only). */
  cleanupPath?: string;
}

/** Trim + cap free-text instructions so prompt size and cost stay bounded. */
function normalizeInstructions(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, 4000) : undefined;
}

/**
 * Accurate copy for the non-extraction failures.
 *
 * These previously all reused PDF_IMPORT_ERRORS.NO_TEXT — so a signed-out user,
 * a malformed request and a bad file type were ALL told "PDF appears to contain
 * only images. Use a text-based PDF." That message is wrong for every one of
 * them, and now that the client renders the server's message verbatim it would
 * actively send users down the wrong path.
 */
const ROUTE_ERRORS = {
  AUTH_REQUIRED: {
    message: 'Please sign in to import a CV.',
    messageAr: 'سجّل الدخول عشان تستورد سيرة ذاتية.',
  },
  NO_FILE: {
    message: "We couldn't find the uploaded file. Please pick the file again.",
    messageAr: 'ما لقيناش الملف المرفوع. اختار الملف تاني.',
  },
  BAD_BODY: {
    message: 'The import request was malformed. Please refresh the page and try again.',
    messageAr: 'طلب الاستيراد وصل غلط. حدّث الصفحة وجرب تاني.',
  },
  NOT_A_PDF: {
    message: 'That file is not a PDF or a supported image (PNG/JPG/WebP).',
    messageAr: 'الملف ده مش PDF ولا صورة مدعومة (PNG/JPG/WebP).',
  },
} as const;

export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  let uid: string | null = null;
  let quotaConsumed = false;
  let cleanupPath: string | undefined;

  try {
    // ── Auth ──
    const authHeader = req.headers.get('authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return NextResponse.json({ error: { code: 'AUTH_REQUIRED', ...ROUTE_ERRORS.AUTH_REQUIRED } }, { status: 401 });
    }
    try {
      const decoded = await adminAuth.verifyIdToken(authHeader.replace('Bearer ', ''));
      uid = decoded.uid;
    } catch {
      return NextResponse.json({ error: { code: 'AUTH_REQUIRED', ...ROUTE_ERRORS.AUTH_REQUIRED } }, { status: 401 });
    }

    // ── Feature gate ──
    const ent = await loadEntitlementServer(uid);
    if (!isFeatureAllowed(ent, 'pdf_import')) {
      return NextResponse.json({ error: { code: 'FEATURE_LOCKED' } }, { status: 403 });
    }

    // ── Rate limit ──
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

    // ── Resolve the upload BEFORE spending quota ──
    const contentType = req.headers.get('content-type') || '';
    const resolved = contentType.includes('multipart/form-data')
      ? await resolveMultipart(req)
      : await resolveStaged(req, uid);
    // Assign BEFORE the error check: a staged upload that we then reject (too
    // large, unreadable) must still be cleaned up, otherwise every failed import
    // leaves a CV file behind in the bucket.
    cleanupPath = resolved.cleanupPath;
    if ('error' in resolved) return resolved.error;

    const { buffer, instructions, language } = resolved;

    if (buffer.length > MAX_IMPORT_BYTES) {
      return NextResponse.json({ error: { code: 'TOO_LARGE', ...PDF_IMPORT_ERRORS.TOO_LARGE } }, { status: 413 });
    }

    // Sniff by magic bytes (MIME from the client is spoofable). We accept PDF
    // AND images — the multimodal model reads any of them directly.
    const mime = sniffFileType(buffer);
    if (!mime) {
      return NextResponse.json({ error: { code: 'NOT_A_PDF', ...ROUTE_ERRORS.NOT_A_PDF } }, { status: 400 });
    }
    const isPdf = mime === 'application/pdf';

    // ── Consume AI quota (atomic) — we always call the model now ──
    const q = await consumeAiQuota(uid);
    if (!q.allowed) {
      return NextResponse.json(
        { error: { code: 'QUOTA_EXCEEDED', used: q.used, limit: q.limit, tier: q.tier } },
        { status: 402 },
      );
    }
    quotaConsumed = true;

    // ── Primary path: send the FILE directly to the multimodal model. ──
    // The model reads the rendered page, so Arabic is correct (no pdf-parse
    // glyph mangling), and scanned PDFs / image CVs work too.
    const fileDataUrl = `data:${mime};base64,${buffer.toString('base64')}`;
    let ai: Awaited<ReturnType<typeof structureCVFromDocument>> | null = null;
    let extractor: 'multimodal' | 'pdf-parse' | 'pdf2json' = 'multimodal';
    let detectedSource: 'linkedin' | 'generic' = 'generic';
    /**
     * DEGRADED = we did NOT read the rendered page; we read pdf-parse's text
     * dump. For Arabic PDFs that text is glyph-mangled ("الإدارة" → "اإلدارة")
     * and the result is often subtly wrong in ways the user must review. The old
     * code fell back silently and returned HTTP 200 with a green confidence
     * badge — presenting garbage as success. Now it is labelled and the client
     * shows a warning instead of a confidence score.
     */
    let degraded = false;

    try {
      ai = await structureCVFromDocument({ fileDataUrl, language, instructions });
    } catch (mmErr) {
      logger.warn('[cv-v2 import-pdf] multimodal failed, considering text path', mmErr);

      // Images have no text layer — there is nothing to fall back TO.
      if (!isPdf) {
        await refundAiQuota(uid).catch(() => {});
        quotaConsumed = false;
        return NextResponse.json({ error: { code: 'AI_FAILED', ...PDF_IMPORT_ERRORS.AI_FAILED } }, { status: 502 });
      }
      // Only start the fallback if there is real time left; otherwise we'd be
      // killed by the platform mid-call and never reach the refund below.
      if (Date.now() - startedAt > FALLBACK_DEADLINE_MS) {
        await refundAiQuota(uid).catch(() => {});
        quotaConsumed = false;
        return NextResponse.json({ error: { code: 'AI_FAILED', ...PDF_IMPORT_ERRORS.AI_FAILED } }, { status: 504 });
      }

      let extracted;
      try {
        extracted = await extractPDFText(buffer);
      } catch {
        await refundAiQuota(uid).catch(() => {});
        quotaConsumed = false;
        return NextResponse.json({ error: { code: 'NO_TEXT', ...PDF_IMPORT_ERRORS.NO_TEXT } }, { status: 400 });
      }
      if (extracted.text.length < 20 || !looksLikeCV(extracted.text)) {
        await refundAiQuota(uid).catch(() => {});
        quotaConsumed = false;
        return NextResponse.json({ error: { code: 'NOT_A_CV', ...PDF_IMPORT_ERRORS.NOT_A_CV } }, { status: 400 });
      }
      const li = detectLinkedInSource(extracted.text);
      detectedSource = li.isLinkedIn ? 'linkedin' : 'generic';
      ai = await structureCVFromPDFText({
        cvText: extracted.text,
        // Pass the EDITOR's language through. This used to be hardcoded 'ar' on
        // the primary path and 'en' here — so the same file produced different
        // heading-language signals depending on which path happened to run.
        language,
        source: detectedSource,
        linkedinHints: li.isLinkedIn ? LINKEDIN_HINTS : undefined,
        instructions,
      });
      extractor = extracted.method;
      degraded = true;
    }

    // ── Quality gate: never present an empty extraction as a success. ──
    if (isExtractionEmpty(ai)) {
      await refundAiQuota(uid).catch(() => {});
      quotaConsumed = false;
      return NextResponse.json(
        { error: { code: 'EXTRACTION_EMPTY', ...PDF_IMPORT_ERRORS.EXTRACTION_EMPTY } },
        { status: 422 },
      );
    }
    // The model reports confidence 0 + empty-ish fields when the file isn't a CV.
    if (ai.confidence <= 0) {
      await refundAiQuota(uid).catch(() => {});
      quotaConsumed = false;
      return NextResponse.json({ error: { code: 'NOT_A_CV', ...PDF_IMPORT_ERRORS.NOT_A_CV } }, { status: 400 });
    }

    const profile = mapPdfToProfile(ai);

    return NextResponse.json({
      profile,
      confidence: ai.confidence,
      unmappedSections: ai.unmappedSections,
      extractor,
      detectedSource,
      degraded,
      ...(degraded
        ? {
            degradedReason: 'text_fallback',
            degradedMessage:
              'We could not read the page visually and fell back to extracting the raw text layer. Arabic text in particular may come through with broken letters — please review every field before applying.',
            degradedMessageAr:
              'ما قدرناش نقرأ الصفحة بصرياً، فرجعنا لاستخراج النص الخام. النص العربي بالذات ممكن يطلع بحروف مكسورة — راجع كل حقل قبل ما تطبّق.',
          }
        : {}),
    });
  } catch (e) {
    if (uid && quotaConsumed) {
      await refundAiQuota(uid).catch(() => {});
    }
    logger.error('[cv-v2 import-pdf] failed', e);
    return NextResponse.json(
      { error: { code: 'AI_FAILED', ...PDF_IMPORT_ERRORS.AI_FAILED } },
      { status: 500 },
    );
  } finally {
    // Never leave a user's CV (name, phone, address) sitting in a bucket that
    // has public read. Awaited, not fire-and-forget: a serverless function is
    // frozen the instant it responds, so a detached promise would often never
    // run. deleteStagedImport swallows its own errors.
    if (cleanupPath) await deleteStagedImport(cleanupPath);
  }
}

/** Either a usable upload or the response to send instead (plus anything to clean up). */
type ResolveResult = ResolvedUpload | { error: NextResponse; cleanupPath?: string };

/** PRIMARY transport: `{ storagePath, instructions?, language? }` JSON body. */
async function resolveStaged(req: NextRequest, uid: string): Promise<ResolveResult> {
  let body: { storagePath?: unknown; instructions?: unknown; language?: unknown };
  try {
    body = await req.json();
  } catch {
    return {
      error: NextResponse.json({ error: { code: 'BAD_BODY', ...ROUTE_ERRORS.BAD_BODY } }, { status: 400 }),
    };
  }

  // Authorization, not validation: without the uid-prefix check a signed-in user
  // could name ANY object in the bucket (another user's CV photo, a portfolio
  // asset) and have us download and AI-transcribe it for them.
  if (!isValidImportPath(body.storagePath, uid)) {
    return {
      error: NextResponse.json({ error: { code: 'NO_FILE', ...ROUTE_ERRORS.NO_FILE } }, { status: 400 }),
    };
  }
  const storagePath = body.storagePath;

  try {
    const staged = await readStagedImport(storagePath);
    return {
      buffer: staged.buffer,
      instructions: normalizeInstructions(body.instructions),
      language: body.language === 'ar' ? 'ar' : 'en',
      cleanupPath: storagePath,
    };
  } catch (err) {
    if (err instanceof StagedFileUnavailable) {
      // `not_found` has nothing to delete; every other reason leaves an object
      // behind that must be swept up.
      const cleanup = err.reason === 'not_found' ? undefined : storagePath;
      if (err.reason === 'too_large') {
        return {
          cleanupPath: cleanup,
          error: NextResponse.json(
            { error: { code: 'TOO_LARGE', ...PDF_IMPORT_ERRORS.TOO_LARGE } },
            { status: 413 },
          ),
        };
      }
      const status = err.reason === 'not_found' ? 404 : 502;
      logger.warn('[cv-v2 import-pdf] staged file unavailable', { reason: err.reason, storagePath });
      return {
        cleanupPath: cleanup,
        error: NextResponse.json(
          {
            error: {
              code: 'UPLOAD_LOST',
              message: 'The uploaded file could not be read back. Please try uploading it again.',
              messageAr: 'ما قدرناش نقرأ الملف اللي اترفع. جرب ترفعه تاني.',
            },
          },
          { status },
        ),
      };
    }
    throw err;
  }
}

/**
 * LEGACY transport: multipart body. Retained only for small files and older
 * clients. Guarded by a Content-Length pre-check so an oversized body gets a
 * parseable JSON 413 from US rather than an HTML error page from the platform.
 */
async function resolveMultipart(req: NextRequest): Promise<ResolveResult> {
  if (contentLengthExceeds(req.headers.get('content-length'))) {
    return {
      error: NextResponse.json(
        {
          error: {
            code: 'TOO_LARGE',
            message: `This upload path is limited to ${Math.floor(VERCEL_SAFE_BODY_BYTES / 1024 / 1024)} MB. Please refresh the page and try again — larger files upload through a different route.`,
            messageAr: `مسار الرفع ده حده ${Math.floor(VERCEL_SAFE_BODY_BYTES / 1024 / 1024)} ميغابايت. حدّث الصفحة وجرب تاني — الملفات الأكبر بترفع بطريقة تانية.`,
          },
        },
        { status: 413 },
      ),
    };
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return {
      error: NextResponse.json({ error: { code: 'BAD_BODY', ...ROUTE_ERRORS.BAD_BODY } }, { status: 400 }),
    };
  }

  const file = form.get('file');
  if (!(file instanceof File)) {
    return {
      error: NextResponse.json({ error: { code: 'NO_FILE', ...ROUTE_ERRORS.NO_FILE } }, { status: 400 }),
    };
  }
  if (file.size > VERCEL_SAFE_BODY_BYTES) {
    return {
      error: NextResponse.json({ error: { code: 'TOO_LARGE', ...PDF_IMPORT_ERRORS.TOO_LARGE } }, { status: 413 }),
    };
  }

  const rawLang = form.get('language');
  return {
    buffer: Buffer.from(await file.arrayBuffer()),
    instructions: normalizeInstructions(form.get('instructions')),
    language: rawLang === 'ar' ? 'ar' : 'en',
  };
}
