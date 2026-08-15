/**
 * Streaming variant of the enrichment orchestrator.
 *
 * Mirrors `cvV2EnrichCv` (the non-streaming Server Action) but fires an
 * `onProgress` callback whenever a sub-flow settles. The route in
 * `/api/cv-v2/enrich-stream` uses this to push NDJSON events to the client
 * so the EnrichPanel can show live "3/6 done" progress instead of a
 * 20–30 second silent spinner.
 *
 * NOT a Server Action — Server Actions can't accept function callbacks
 * (they're RPC, args must be JSON-serializable). This is a plain
 * server-only helper called directly from the API route handler.
 *
 * Schemas + planner come from `enrich-plan.ts` so this stays
 * implementation-only and the route + Phase-A non-streaming orchestrator
 * share the same input/output contract.
 */

import { cvV2GenerateSummary } from '@/ai/flows/cv-v2-generate-summary';
import { cvV2EnhanceBullet } from '@/ai/flows/cv-v2-enhance-bullet';
import { cvV2SuggestSkills } from '@/ai/flows/cv-v2-suggest-skills';
import { cvV2EnrichCvSinglePrompt } from '@/ai/flows/cv-v2-enrich-cv-single-prompt';
import {
  EnrichInputSchema,
  MAX_BULLET_CALLS,
  type EnrichInput,
  type EnrichOutput,
} from './enrich-plan';

/**
 * Phase D — single-prompt vs multi-flow dispatcher.
 *
 * `CV_V2_ENRICH_MODE=single`  → one mega-prompt Gemini call (cheaper + often
 *                               faster, slightly less per-bullet quality)
 * anything else / unset       → multi-flow (Phase A/B; safer baseline)
 *
 * Defaulting to multi protects existing users from a quality regression
 * we haven't measured yet. Flip the env var in staging, run a sample of
 * enrichments side-by-side, then promote.
 */
export type EnrichMode = 'single' | 'multi';
export function getEnrichMode(): EnrichMode {
  return process.env.CV_V2_ENRICH_MODE === 'single' ? 'single' : 'multi';
}

/**
 * Event types pushed to the client over the NDJSON stream. The shape is
 * intentionally tiny — one `kind` + the minimum data the panel needs to
 * update its counter or render a partial result. The final `done` event
 * carries the assembled `EnrichOutput` so the panel can render the full
 * diff UI exactly the same way as the Phase-A path.
 */
export type EnrichProgressEvent =
  | { kind: 'started'; total: number }
  | { kind: 'summary-done'; ok: boolean }
  | { kind: 'skills-done'; ok: boolean; count: number }
  | { kind: 'bullet-done'; experienceId: string; bulletId: string; ok: boolean }
  | { kind: 'done'; payload: EnrichOutput }
  | { kind: 'error'; message: string };

export async function runEnrichmentStreaming(
  input: EnrichInput,
  onProgress: (event: EnrichProgressEvent) => void,
): Promise<EnrichOutput> {
  const parsed = EnrichInputSchema.parse(input);
  const t0 = Date.now();

  const allBullets = parsed.scope.bullets
    ? parsed.experiences.flatMap((e) =>
        e.bullets.map((b) => ({
          experienceId: e.id,
          experience: e,
          bullet: b,
        })),
      )
    : [];
  const bulletWork = allBullets.slice(0, MAX_BULLET_CALLS);

  const totalJobs =
    (parsed.scope.summary ? 1 : 0) +
    (parsed.scope.skills ? 1 : 0) +
    bulletWork.length;

  onProgress({ kind: 'started', total: totalJobs });

  // ── Phase D — single-prompt mode short-circuit ──
  // One Gemini call produces summary + bullets + skills. We can't stream
  // per-sub-flow progress (the model returns everything at once), so we
  // just fire one rolled-up event per slot when the mega-call resolves.
  // This keeps the client's progress bar working without changing the
  // event protocol.
  //
  // Billing note: `stats.{totalCalls,succeeded,failed}` here count SUB-TASKS
  // (summary / skills / each bullet) for the progress UI — NOT model API
  // calls. This path makes exactly ONE model call. The enrich-stream route is
  // the authority on quota and bills per real model call (1 unit), reconciling
  // its worst-case reservation down accordingly. Keep the two concerns
  // separate: stats describe work done, the route decides what's charged.
  if (getEnrichMode() === 'single') {
    try {
      const payload = await cvV2EnrichCvSinglePrompt(parsed);
      if (parsed.scope.summary) {
        onProgress({
          kind: 'summary-done',
          ok: !(payload.summary?.skipped ?? true),
        });
      }
      if (parsed.scope.skills) {
        onProgress({
          kind: 'skills-done',
          ok: payload.suggestedSkills.length > 0,
          count: payload.suggestedSkills.length,
        });
      }
      for (const b of payload.bullets) {
        onProgress({
          kind: 'bullet-done',
          experienceId: b.experienceId,
          bulletId: b.bulletId,
          ok: !b.failed,
        });
      }
      // Wall-clock duration came from the single-prompt flow's own clock;
      // overwrite with the orchestrator's so stats.durationMs reflects
      // the user-visible latency (validation + flow + marshal).
      const finalPayload: EnrichOutput = {
        ...payload,
        stats: { ...payload.stats, durationMs: Date.now() - t0 },
      };
      onProgress({ kind: 'done', payload: finalPayload });
      return finalPayload;
    } catch (e) {
      onProgress({
        kind: 'error',
        message: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
  }

  // Build promise tracks. Each track resolves AND fires its own progress
  // event the moment it settles — `Promise.allSettled` waits for all but
  // doesn't block individual settle notifications.
  let summaryAfter: { en: string; ar: string } | null = null;
  let summaryFailed = false;
  let suggestedSkills: EnrichOutput['suggestedSkills'] = [];
  let skillsFailed = false;
  const bulletResults: EnrichOutput['bullets'] = bulletWork.map((w) => ({
    experienceId: w.experienceId,
    bulletId: w.bullet.id,
    before: { en: w.bullet.en, ar: w.bullet.ar },
    after: { en: w.bullet.en, ar: w.bullet.ar },
    failed: true,
  }));

  const summaryPromise = parsed.scope.summary
    ? cvV2GenerateSummary({
        fullNameEn: parsed.fullNameEn,
        fullNameAr: parsed.fullNameAr,
        jobTitleEn: parsed.jobTitleEn,
        jobTitleAr: parsed.jobTitleAr,
        yearsOfExperience: parsed.yearsOfExperience,
        industry: parsed.industry,
        experiences: parsed.experiences.slice(0, 5).map((e) => ({
          jobTitle: e.jobTitleEn || e.jobTitleAr,
          company: e.companyEn || e.companyAr || '',
          topAccomplishments: e.bullets
            .slice(0, 3)
            .map((b) => b.en || b.ar)
            .filter(Boolean),
        })),
        topSkills: parsed.existingSkills.slice(0, 10),
        targetKeywords: parsed.targetKeywords,
      })
        .then((v) => {
          summaryAfter = { en: v.summaryEn, ar: v.summaryAr };
          onProgress({ kind: 'summary-done', ok: true });
        })
        .catch(() => {
          summaryFailed = true;
          onProgress({ kind: 'summary-done', ok: false });
        })
    : Promise.resolve();

  const skillsPromise = parsed.scope.skills
    ? cvV2SuggestSkills({
        jobTitleEn: parsed.jobTitleEn,
        jobTitleAr: parsed.jobTitleAr,
        industry: parsed.industry,
        existingSkills: parsed.existingSkills,
        experiences: parsed.experiences.slice(0, 8).map((e) => ({
          jobTitle: e.jobTitleEn || e.jobTitleAr,
          company: e.companyEn || e.companyAr,
          responsibilities: e.bullets.map((b) => b.en || b.ar).filter(Boolean),
        })),
      })
        .then((v) => {
          suggestedSkills = v.suggestions;
          onProgress({ kind: 'skills-done', ok: true, count: v.suggestions.length });
        })
        .catch(() => {
          skillsFailed = true;
          onProgress({ kind: 'skills-done', ok: false, count: 0 });
        })
    : Promise.resolve();

  const bulletPromises = bulletWork.map((w, i) =>
    cvV2EnhanceBullet({
      bulletEn: w.bullet.en,
      bulletAr: w.bullet.ar,
      jobTitleEn: w.experience.jobTitleEn,
      jobTitleAr: w.experience.jobTitleAr,
      companyEn: w.experience.companyEn,
      companyAr: w.experience.companyAr,
      targetKeywords: parsed.targetKeywords,
    })
      .then((v) => {
        bulletResults[i] = {
          experienceId: w.experienceId,
          bulletId: w.bullet.id,
          before: { en: w.bullet.en, ar: w.bullet.ar },
          after: { en: v.bulletEn, ar: v.bulletAr },
          failed: false,
        };
        onProgress({
          kind: 'bullet-done',
          experienceId: w.experienceId,
          bulletId: w.bullet.id,
          ok: true,
        });
      })
      .catch(() => {
        onProgress({
          kind: 'bullet-done',
          experienceId: w.experienceId,
          bulletId: w.bullet.id,
          ok: false,
        });
      }),
  );

  await Promise.allSettled([summaryPromise, skillsPromise, ...bulletPromises]);

  // Marshal final payload
  let summary: EnrichOutput['summary'] = null;
  let succeeded = 0;
  let failed = 0;

  if (parsed.scope.summary) {
    if (summaryAfter) {
      summary = {
        before: { en: parsed.currentSummaryEn, ar: parsed.currentSummaryAr },
        after: summaryAfter,
        skipped: false,
      };
      succeeded += 1;
    } else {
      summary = {
        before: { en: parsed.currentSummaryEn, ar: parsed.currentSummaryAr },
        after: { en: parsed.currentSummaryEn, ar: parsed.currentSummaryAr },
        skipped: true,
      };
      failed += 1;
    }
  }
  if (parsed.scope.skills) {
    if (!skillsFailed) succeeded += 1;
    else failed += 1;
  }
  for (const b of bulletResults) {
    if (b.failed) failed += 1;
    else succeeded += 1;
  }

  const payload: EnrichOutput = {
    summary,
    bullets: bulletResults,
    suggestedSkills,
    stats: {
      totalCalls: succeeded + failed,
      succeeded,
      failed,
      durationMs: Date.now() - t0,
    },
  };

  onProgress({ kind: 'done', payload });
  return payload;
}
