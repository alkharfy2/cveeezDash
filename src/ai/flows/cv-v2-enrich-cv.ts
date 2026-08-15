'use server';

/**
 * cveeez 2.0 — one-click CV enrichment orchestrator.
 *
 * Fans out to three existing flows in parallel and returns a single payload
 * the editor can diff and partially apply:
 *   1. cvV2GenerateSummary  → improved summary (bilingual)
 *   2. cvV2EnhanceBullet × N → every responsibility bullet rewritten
 *   3. cvV2SuggestSkills    → skill gaps the experiences hint at
 *
 * NOT a new prompt — purely an orchestrator. The individual prompts stay
 * the single source of truth so we don't maintain two copies of the
 * "action-verb forward, don't invent metrics" rules.
 *
 * `Promise.allSettled` so one bullet failing doesn't sink the whole run.
 * Each failed sub-call counts in `stats.failed` and the route refunds
 * exactly that many calls from the bulk quota the caller pre-consumed.
 *
 * Returned shape carries BOTH `before` and `after` for every field so the
 * UI can render a true diff and the apply step can detect user drift
 * (the user typed a different summary while we were busy).
 *
 * Schemas / planner live in `lib/cv-v2/ai/enrich-plan.ts` — anything
 * exported from this `'use server'` module becomes a Server Action and
 * must be async, so sync helpers stay there.
 */

import { cvV2GenerateSummary } from './cv-v2-generate-summary';
import { cvV2EnhanceBullet } from './cv-v2-enhance-bullet';
import { cvV2SuggestSkills } from './cv-v2-suggest-skills';
import {
  EnrichInputSchema,
  MAX_BULLET_CALLS,
  type EnrichInput,
  type EnrichOutput,
} from '@/lib/cv-v2/ai/enrich-plan';

export type { EnrichInput, EnrichOutput } from '@/lib/cv-v2/ai/enrich-plan';

export async function cvV2EnrichCv(input: EnrichInput): Promise<EnrichOutput> {
  // Schema-validate input at the boundary — the API route already does this
  // for the wrapper, but parsing here means callers (e.g. internal jobs) get
  // the same guarantees as external callers.
  const parsed = EnrichInputSchema.parse(input);
  const t0 = Date.now();

  // Collect bullets up to the cap. The truncation is intentional and the
  // route reflects it back to the user via stats; refusing the whole run
  // would be worse UX than enriching the first 30.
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

  // ── Build the parallel job list ──
  const summaryJob = parsed.scope.summary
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
    : null;

  const skillsJob = parsed.scope.skills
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
    : null;

  const bulletJobs = bulletWork.map((w) =>
    cvV2EnhanceBullet({
      bulletEn: w.bullet.en,
      bulletAr: w.bullet.ar,
      jobTitleEn: w.experience.jobTitleEn,
      jobTitleAr: w.experience.jobTitleAr,
      companyEn: w.experience.companyEn,
      companyAr: w.experience.companyAr,
      targetKeywords: parsed.targetKeywords,
    }),
  );

  // ── Run all in parallel; allSettled so partial failures survive ──
  const [summaryResult, skillsResult, ...bulletResults] = await Promise.allSettled([
    summaryJob ?? Promise.resolve(null),
    skillsJob ?? Promise.resolve(null),
    ...bulletJobs,
  ]);

  // ── Marshal output ──
  let summary: EnrichOutput['summary'] = null;
  let failed = 0;
  let succeeded = 0;

  if (parsed.scope.summary) {
    if (summaryResult.status === 'fulfilled' && summaryResult.value) {
      const v = summaryResult.value as { summaryEn: string; summaryAr: string };
      summary = {
        before: { en: parsed.currentSummaryEn, ar: parsed.currentSummaryAr },
        after: { en: v.summaryEn, ar: v.summaryAr },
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

  let suggestedSkills: EnrichOutput['suggestedSkills'] = [];
  if (parsed.scope.skills) {
    if (skillsResult.status === 'fulfilled' && skillsResult.value) {
      const v = skillsResult.value as {
        suggestions: Array<{
          nameEn: string;
          nameAr: string;
          level: 'intermediate' | 'advanced' | 'expert';
          reason: string;
        }>;
      };
      suggestedSkills = v.suggestions;
      succeeded += 1;
    } else {
      failed += 1;
    }
  }

  const bullets: EnrichOutput['bullets'] = bulletWork.map((w, i) => {
    const r = bulletResults[i];
    if (r && r.status === 'fulfilled' && r.value) {
      const v = r.value as { bulletEn: string; bulletAr: string };
      succeeded += 1;
      return {
        experienceId: w.experienceId,
        bulletId: w.bullet.id,
        before: { en: w.bullet.en, ar: w.bullet.ar },
        after: { en: v.bulletEn, ar: v.bulletAr },
        failed: false,
      };
    }
    failed += 1;
    return {
      experienceId: w.experienceId,
      bulletId: w.bullet.id,
      before: { en: w.bullet.en, ar: w.bullet.ar },
      after: { en: w.bullet.en, ar: w.bullet.ar },
      failed: true,
    };
  });

  return {
    summary,
    bullets,
    suggestedSkills,
    stats: {
      totalCalls: succeeded + failed,
      succeeded,
      failed,
      durationMs: Date.now() - t0,
    },
  };
}
