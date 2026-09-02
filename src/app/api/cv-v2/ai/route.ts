/**
 * /api/cv-v2/ai — the single guarded entrypoint for every cv-v2 AI flow.
 *
 * Why this exists: the 7 AI flows in `src/ai/flows/cv-v2-*` are expensive
 * (Gemini) and were previously callable as raw `'use server'` actions with
 * NO auth, NO server-side quota, NO rate limit — the Free-tier "3 calls/month"
 * limit was enforced client-side only and trivially bypassed. That was a
 * direct cost-abuse + DoS hole.
 *
 * Every AI request now goes through here and must pass, in order:
 *   1. Firebase ID-token auth (Bearer header).
 *   2. Feature gate — the user's entitlement must allow this feature.
 *   3. Rate limit (AI_GENERATION preset, per user).
 *   4. Atomic monthly quota consume (server-authoritative; client can't lie).
 * Only then is the flow invoked. If the flow throws, the quota is refunded.
 *
 * The flow modules are imported here (server-only). Because no client
 * component imports them anymore, Next.js no longer exposes them as callable
 * server-action endpoints — this route is the only door.
 */

import { NextRequest, NextResponse } from 'next/server';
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
  consumeAiQuota,
  refundAiQuota,
  consumeAiQuotaBulk,
  refundAiQuotaBulk,
} from '@/services/cv-v2-entitlements-server';
import { isFeatureAllowed, type FeatureKey } from '@/lib/cv-v2/entitlements/schema';

import { cvV2GenerateSummary } from '@/ai/flows/cv-v2-generate-summary';
import { cvV2EnhanceBullet } from '@/ai/flows/cv-v2-enhance-bullet';
import { cvV2TranslateText } from '@/ai/flows/cv-v2-translate-text';
import { cvV2AuditResume } from '@/ai/flows/cv-v2-audit-resume';
import { cvV2GenerateCoverLetter } from '@/ai/flows/cv-v2-generate-cover-letter';
import { cvV2AtsMatch } from '@/ai/flows/cv-v2-ats-match';
import { cvV2SuggestSkills } from '@/ai/flows/cv-v2-suggest-skills';
import { cvV2CommandEdit } from '@/ai/flows/cv-v2-command-edit';
import { cvV2EnrichCv } from '@/ai/flows/cv-v2-enrich-cv';
import { cvV2EnrichCvSinglePrompt } from '@/ai/flows/cv-v2-enrich-cv-single-prompt';
import {
  planEnrichmentCalls,
  sliceEnrichInput,
  EnrichInputSchema,
  type EnrichInput,
  type EnrichOutput,
} from '@/lib/cv-v2/ai/enrich-plan';
import { sliceCommandEditInput } from '@/lib/cv-v2/ai/command-ops';
import type { CommandEditInput } from '@/ai/flows/cv-v2-command-edit';
import { getEnrichMode } from '@/lib/cv-v2/ai/enrich-stream';

export const runtime = 'nodejs';
/**
 * 120 s, not 60: 60 was Vercel HOBBY's hard ceiling, and this project is on
 * Pro. The number matters because the flow's own budget has to fit under it —
 * a Gemini rotation across six keys and three models, and then a
 * cross-provider replay when that rotation comes up empty. At 60 s there was
 * no arrangement of those that left the replay any room, so a dead Gemini was
 * a dead feature.
 */
export const maxDuration = 120;

/**
 * Cap on the serialized input — a FINAL abuse guard (token-bomb / memory).
 * Measured AFTER the per-flow server-side slicing below, so a legitimately
 * big CV that the flow would trim anyway isn't rejected at the door.
 */
const MAX_INPUT_BYTES = 32_000;

/**
 * Internal deadline for flow execution — comfortably below maxDuration so the
 * catch/refund path ALWAYS runs before the platform kills the function.
 * Without it, a slow provider ladder blew past the ceiling and the pre-charged
 * quota (up to 32 units for enrich) was never refunded.
 *
 * It also has to be BIGGER than everything it contains, which at 45 s it was
 * not: the Gemini rotation alone was allowed 60 s, so the deadline fired first
 * every time and the cross-provider fallback beneath it never ran. The budget
 * now reads primary 35 s + up to two 25 s fallback attempts = 85 s < 90 s.
 * If any of those three numbers changes, redo this sum.
 */
const FLOW_DEADLINE_MS = 90_000;

/** Race a flow against the internal deadline. Timeout errors carry
 *  `code: 'ai_timeout'` so the catch block can answer with a clean 504. */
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

type FlowName =
  | 'generate-summary'
  | 'enhance-bullet'
  | 'translate'
  | 'audit'
  | 'cover-letter'
  | 'ats-match'
  | 'suggest-skills'
  | 'command-edit'
  | 'enrich';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const FLOWS: Record<FlowName, { feature: FeatureKey; run: (input: any) => Promise<unknown> }> = {
  'generate-summary': { feature: 'ai_summary', run: cvV2GenerateSummary },
  'enhance-bullet': { feature: 'ai_bullet_enhance', run: cvV2EnhanceBullet },
  'translate': { feature: 'ai_translate', run: cvV2TranslateText },
  'audit': { feature: 'ai_audit', run: cvV2AuditResume },
  'cover-letter': { feature: 'ai_cover_letter', run: cvV2GenerateCoverLetter },
  'ats-match': { feature: 'ai_ats_match', run: cvV2AtsMatch },
  'suggest-skills': { feature: 'ai_skills_suggest', run: cvV2SuggestSkills },
  'command-edit': { feature: 'ai_command_edit', run: cvV2CommandEdit },
  // 'enrich' is special-cased in POST below — it consumes N quota atomically
  // (one click can equal 8–14 sub-flow calls) and refunds only the failed
  // count when partial. The `run` entry exists for typing / feature lookup
  // but is NOT invoked through the generic path.
  'enrich': { feature: 'ai_enrich', run: cvV2EnrichCv },
};

export async function POST(req: NextRequest) {
  let uid: string | null = null;
  let quotaConsumed = false;
  // For 'enrich' we pre-consume N calls in one transaction; track how many
  // so the catch-block can refund the whole budget if the run throws.
  let bulkConsumed = 0;
  try {
    // ── 1. Auth ──
    const authHeader = req.headers.get('authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return NextResponse.json({ error: 'auth_required' }, { status: 401 });
    }
    try {
      const decoded = await adminAuth.verifyIdToken(authHeader.replace('Bearer ', ''));
      uid = decoded.uid;
    } catch {
      return NextResponse.json({ error: 'invalid_token' }, { status: 401 });
    }

    // ── Parse + validate body ──
    const body = await req.json().catch(() => null);
    const flowName = body?.flow as FlowName | undefined;
    let input = body?.input;
    if (!flowName || !(flowName in FLOWS)) {
      return NextResponse.json({ error: 'unknown_flow' }, { status: 400 });
    }
    if (input == null || typeof input !== 'object') {
      return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
    }

    // ── Server-side slicing BEFORE the size cap ──
    // The command-edit flow slices to 12 experiences × 15 bullets (etc.) and
    // enrich to 8 experiences / 30 bullets anyway — apply the same slice here
    // so the cap measures what the model will actually see, not the raw CV.
    let enrichTruncatedBullets = 0;
    if (flowName === 'command-edit') {
      input = sliceCommandEditInput(input as CommandEditInput);
    } else if (flowName === 'enrich') {
      const sliced = sliceEnrichInput(input as EnrichInput);
      enrichTruncatedBullets = sliced.truncatedBullets;
      const parsedEnrich = EnrichInputSchema.safeParse(sliced.input);
      if (!parsedEnrich.success) {
        return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
      }
      input = parsedEnrich.data;
    }
    if (JSON.stringify(input).length > MAX_INPUT_BYTES) {
      return NextResponse.json({ error: 'input_too_large' }, { status: 413 });
    }

    const { feature, run } = FLOWS[flowName];

    // ── 2. Feature gate (server-authoritative) ──
    const ent = await loadEntitlementServer(uid);
    if (!isFeatureAllowed(ent, feature)) {
      return NextResponse.json(
        { error: 'feature_locked', feature },
        { status: 403 },
      );
    }

    // ── 3. Rate limit ──
    const ip = getClientIp(req.headers);
    const rl = await checkRateLimit(
      getRateLimitIdentifier(uid, ip, 'userId') + ':cv_v2_ai',
      RateLimitPresets.AI_GENERATION,
    );
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'rate_limited', retryAfter: formatTimeRemaining(rl.resetTime) },
        { status: 429 },
      );
    }

    // ── 4. Atomic quota consume ──
    // 'enrich' fans out to N sub-flows in one click and MUST reserve N
    // quota up-front so the orchestrator doesn't run halfway and fail
    // mid-stream. Single-flow callers use the legacy 1-call path.
    if (flowName === 'enrich') {
      const plan = planEnrichmentCalls(input as EnrichInput);
      if (plan.total === 0) {
        return NextResponse.json({ error: 'enrich_empty_scope' }, { status: 400 });
      }
      const q = await consumeAiQuotaBulk(uid, plan.total);
      if (!q.allowed) {
        return NextResponse.json(
          {
            error: 'quota_exceeded',
            needed: q.needed,
            used: q.used,
            limit: q.limit,
            tier: q.tier,
          },
          { status: 402 },
        );
      }
      bulkConsumed = plan.total;

      const isSinglePrompt = getEnrichMode() === 'single';
      const data = (await withDeadline(() =>
        isSinglePrompt
          ? cvV2EnrichCvSinglePrompt(input as EnrichInput)
          : cvV2EnrichCv(input as EnrichInput),
      )) as EnrichOutput;
      // Reconcile the worst-case reservation down to the REAL number of model
      // calls — identical logic to the enrich-stream route (they must agree):
      //   single-prompt mode: the whole run is ONE model call. Bill 1 unit if
      //     anything landed (0 if it failed outright) and refund the rest —
      //     otherwise a single-mode enrich charged N units for 1 call.
      //   multi mode: each sub-task IS its own model call, so bill the ones
      //     that succeeded and refund the failures.
      const billed = isSinglePrompt
        ? (data.stats.succeeded > 0 ? 1 : 0)
        : data.stats.succeeded;
      const refund = Math.max(0, bulkConsumed - billed);
      if (refund > 0) {
        await refundAiQuotaBulk(uid, refund).catch(() => {});
        bulkConsumed -= refund;
      }
      return NextResponse.json({
        // truncatedBullets comes from the pre-cap slice — after slicing, the
        // planner sees an already-truncated payload and would report 0.
        data: { ...data, truncatedBullets: enrichTruncatedBullets },
      });
    }

    const q = await consumeAiQuota(uid);
    if (!q.allowed) {
      return NextResponse.json(
        { error: 'quota_exceeded', used: q.used, limit: q.limit, tier: q.tier },
        { status: 402 },
      );
    }
    quotaConsumed = true;

    // ── Run the flow (inside the internal deadline) ──
    const data = await withDeadline(() => run(input));
    return NextResponse.json({ data });
  } catch (e) {
    // Refund the quota the failed call consumed (best-effort, non-fatal).
    // This path is guaranteed to run BEFORE the platform kill because flow
    // execution is capped at FLOW_DEADLINE_MS < maxDuration.
    if (uid && quotaConsumed) {
      await refundAiQuota(uid).catch(() => {});
    }
    if (uid && bulkConsumed > 0) {
      await refundAiQuotaBulk(uid, bulkConsumed).catch(() => {});
    }
    logger.error('[cv-v2 ai] flow failed', e);
    const code = (e as { code?: string })?.code;
    if (code === 'ai_timeout') {
      // Quota fully refunded above — a retry costs the user nothing extra.
      return NextResponse.json({ error: 'ai_timeout' }, { status: 504 });
    }
    if (code === 'media_unsupported_by_fallback') {
      return NextResponse.json({ error: 'media_unsupported' }, { status: 503 });
    }
    return NextResponse.json({ error: 'ai_failed' }, { status: 500 });
  }
}
