/**
 * POST /api/cv-v2/enrich-stream — NDJSON-streaming variant of /api/cv-v2/ai
 * for the 'enrich' flow.
 *
 * Why a separate route from /api/cv-v2/ai:
 *   - That route returns a single JSON body. NDJSON requires returning a
 *     ReadableStream — different response shape, so cleaner to split.
 *   - Same auth + entitlement + bulk-quota logic as the non-streaming
 *     enrich path; just the response wire format changes.
 *
 * Wire format: each line is a JSON object terminated by `\n`. The final line
 * has `kind: 'done'` and carries the full EnrichOutput payload so the client
 * can apply the same diff UI as the non-streaming path. Failures push
 * `kind: 'error'` and the connection closes.
 *
 * Partial-failure refund mirrors the /api/cv-v2/ai path: the `done` event's
 * `stats.failed` count is refunded from the pre-consumed bulk quota so the
 * user only pays for landed sub-calls.
 */

import { NextRequest } from 'next/server';
import { adminAuth } from '@/firebase/admin-config';
import { logger } from '@/lib/utils/logger';
import {
  checkRateLimit,
  getClientIp,
  getRateLimitIdentifier,
  formatTimeRemaining,
  RateLimitPresets,
} from '@/middleware/rate-limiter';
import {
  loadEntitlementServer,
  consumeAiQuotaBulk,
  refundAiQuotaBulk,
} from '@/services/cv-v2-entitlements-server';
import { isFeatureAllowed } from '@/lib/cv-v2/entitlements/schema';
import {
  planEnrichmentCalls,
  sliceEnrichInput,
  EnrichInputSchema,
  type EnrichInput,
} from '@/lib/cv-v2/ai/enrich-plan';
import {
  runEnrichmentStreaming,
  getEnrichMode,
  type EnrichProgressEvent,
} from '@/lib/cv-v2/ai/enrich-stream';

export const runtime = 'nodejs';
/**
 * «تحسين شامل» is the one AI action that legitimately needs minutes, not
 * seconds: multi mode fans out to 6-14 sub-calls, each of which may walk a
 * model ladder and then a cross-provider fallback before it lands. At 60 s the
 * run was structurally unable to finish whenever Gemini was slow — the panel
 * reached "3/6 · 50%" and then reported ai_timeout, which is exactly what was
 * measured in production. Unlike the single-shot flows there is no 60 s client
 * abort to respect here: the NDJSON stream keeps reporting progress, so a
 * longer window is time the user can watch rather than time they wait blind.
 */
export const maxDuration = 120;

/** Final abuse guard — measured AFTER sliceEnrichInput (see /api/cv-v2/ai). */
const MAX_INPUT_BYTES = 32_000;

/**
 * Internal deadline — comfortably below maxDuration so the error/refund branch
 * always runs (and flushes its final NDJSON event) before the platform kills
 * the function mid-reservation.
 */
const FLOW_DEADLINE_MS = 90_000;

async function withDeadline<T>(run: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gate = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error('ai_timeout'), { code: 'ai_timeout' })),
      FLOW_DEADLINE_MS,
    );
  });
  try {
    return await Promise.race([run(), gate]);
  } finally {
    clearTimeout(timer);
  }
}

/** One JSON value → one NDJSON line ending in '\n'. */
function encodeLine(event: EnrichProgressEvent | { kind: 'error'; message: string }): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(event) + '\n');
}

/** Bail early without opening the stream — returns a normal JSON error. */
function plainJson(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function POST(req: NextRequest) {
  // ── 1. Auth ──
  const authHeader = req.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return plainJson({ error: 'auth_required' }, 401);
  }
  let uid: string;
  try {
    const decoded = await adminAuth.verifyIdToken(authHeader.replace('Bearer ', ''));
    uid = decoded.uid;
  } catch {
    return plainJson({ error: 'invalid_token' }, 401);
  }

  // ── Parse + validate body ──
  const body = await req.json().catch(() => null);
  const rawInput = body?.input as EnrichInput | undefined;
  if (rawInput == null || typeof rawInput !== 'object') {
    return plainJson({ error: 'invalid_input' }, 400);
  }
  // Slice BEFORE validating/measuring — the pipeline truncates to 8 experiences
  // / 30 bullets anyway, so the size cap should judge the sliced payload.
  const sliced = sliceEnrichInput(rawInput);
  // Validate up-front: planEnrichmentCalls used to dereference the unvalidated
  // body and turn a malformed request into a naked 500.
  const parsedInput = EnrichInputSchema.safeParse(sliced.input);
  if (!parsedInput.success) {
    return plainJson({ error: 'invalid_input' }, 400);
  }
  const input = parsedInput.data;
  if (JSON.stringify(input).length > MAX_INPUT_BYTES) {
    return plainJson({ error: 'input_too_large' }, 413);
  }

  // ── 2. Feature gate ──
  const ent = await loadEntitlementServer(uid);
  if (!isFeatureAllowed(ent, 'ai_enrich')) {
    return plainJson({ error: 'feature_locked', feature: 'ai_enrich' }, 403);
  }

  // ── 3. Rate limit ──
  const ip = getClientIp(req.headers);
  const rl = await checkRateLimit(
    getRateLimitIdentifier(uid, ip, 'userId') + ':cv_v2_ai',
    RateLimitPresets.AI_GENERATION,
  );
  if (!rl.allowed) {
    return plainJson(
      { error: 'rate_limited', retryAfter: formatTimeRemaining(rl.resetTime) },
      429,
    );
  }

  // ── 4. Bulk quota ──
  const plan = planEnrichmentCalls(input);
  if (plan.total === 0) {
    return plainJson({ error: 'enrich_empty_scope' }, 400);
  }
  // Billing unit: ONE quota unit == ONE model API call.
  //
  // We can't know up front whether the run will dispatch one call per sub-task
  // (multi mode) or a single mega-call (single-prompt mode), so we reserve the
  // worst case (`plan.total`) up front for an atomic quota check, then refund
  // the surplus below once the actual model-call count is known. Reserving the
  // max avoids a mid-run quota failure; the post-run reconciliation guarantees
  // the user is only ever debited for calls actually made + landed.
  const q = await consumeAiQuotaBulk(uid, plan.total);
  if (!q.allowed) {
    return plainJson(
      {
        error: 'quota_exceeded',
        needed: q.needed,
        used: q.used,
        limit: q.limit,
        tier: q.tier,
      },
      402,
    );
  }
  let bulkConsumed = plan.total;
  const isSinglePrompt = getEnrichMode() === 'single';

  // ── 5. Stream ──
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const push = (event: EnrichProgressEvent | { kind: 'error'; message: string }) => {
        try {
          controller.enqueue(encodeLine(event));
        } catch {
          // Controller already closed (client disconnected) — swallow.
        }
      };
      try {
        const result = await withDeadline(() => runEnrichmentStreaming(input, push));
        // Truncation note rides as part of the final done payload — easier
        // for the client than a separate event. The count comes from the
        // pre-cap slice (the planner sees an already-truncated payload).
        push({
          kind: 'done',
          payload: {
            ...result,
            // Cast — the schema doesn't have truncatedBullets but the client
            // type does. We append at the wire layer to match /api/cv-v2/ai.
            ...({ truncatedBullets: sliced.truncatedBullets } as Record<string, number>),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          } as any,
        });
        // Reconcile the reservation down to the real number of model calls.
        //
        //   single-prompt mode: the whole run is ONE model call. Bill 1 unit if
        //     anything landed, 0 if the mega-call failed outright. Refund the
        //     rest of the worst-case reservation (otherwise we'd charge N units
        //     for 1 call — the over-charge this fixes).
        //   multi mode: each sub-task IS its own model call, so bill the calls
        //     that succeeded and refund the ones that failed (== stats.failed).
        const billed = isSinglePrompt
          ? (result.stats.succeeded > 0 ? 1 : 0)
          : result.stats.succeeded;
        const refund = Math.max(0, bulkConsumed - billed);
        if (refund > 0) {
          await refundAiQuotaBulk(uid, refund).catch(() => {});
          bulkConsumed -= refund;
        }
      } catch (e) {
        logger.error('[cv-v2 enrich-stream] failed', e);
        // Fixed error CODE on the wire — never the raw message. Gateway errors
        // embed the provider/key attempt inventory; details stay in the server
        // log above. 'ai_timeout' tells the client the run hit the internal
        // deadline (unfinished sub-tasks failed, nothing charged — retryable).
        const code = (e as { code?: string })?.code === 'ai_timeout' ? 'ai_timeout' : 'ai_failed';
        push({ kind: 'error', message: code });
        // Whole run failed or timed out — refund the entire bulk reservation
        // (this reconciliation ALWAYS runs: the deadline fires well before the
        // platform kill).
        if (bulkConsumed > 0) {
          await refundAiQuotaBulk(uid, bulkConsumed).catch(() => {});
          bulkConsumed = 0;
        }
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      // application/x-ndjson is the de-facto standard for line-delimited JSON
      // streams. Disabling caches matters here — intermediaries that buffer
      // would defeat the whole point of progress events.
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      // Hint to Nginx-style proxies to not buffer.
      'X-Accel-Buffering': 'no',
    },
  });
}
