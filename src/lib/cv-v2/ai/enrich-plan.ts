/**
 * Shared types + planner for the enrichment pipeline.
 *
 * Lives outside the `'use server'` flow module so the API route can call
 * `planEnrichmentCalls` synchronously to compute the bulk quota up-front.
 * Anything exported from a `'use server'` file becomes a Server Action and
 * must be async — sync helpers like this one belong here instead.
 */

import { z } from 'zod';

// ===== Schemas =====

const EnrichBulletSchema = z.object({
  id: z.string(),
  en: z.string(),
  ar: z.string(),
});

export const EnrichExperienceSchema = z.object({
  id: z.string(),
  jobTitleEn: z.string(),
  jobTitleAr: z.string(),
  companyEn: z.string().optional(),
  companyAr: z.string().optional(),
  bullets: z.array(EnrichBulletSchema),
});

export const EnrichInputSchema = z.object({
  jobTitleEn: z.string(),
  jobTitleAr: z.string(),
  fullNameEn: z.string(),
  fullNameAr: z.string(),
  yearsOfExperience: z.number().optional(),
  industry: z.string().optional(),
  currentSummaryEn: z.string(),
  currentSummaryAr: z.string(),
  experiences: z.array(EnrichExperienceSchema).max(8),
  existingSkills: z.array(z.string()).max(50),
  // Missing keywords from the JD-match panel — when present, the enrichment
  // weaves them into the summary/bullets where the experience credibly
  // supports them (the "استهداف وظيفة" pipeline: JD match → targeted enrich).
  targetKeywords: z.array(z.string().max(80)).max(30).optional(),
  scope: z
    .object({
      summary: z.boolean().default(true),
      bullets: z.boolean().default(true),
      skills: z.boolean().default(true),
    })
    .default({ summary: true, bullets: true, skills: true }),
});

export type EnrichInput = z.infer<typeof EnrichInputSchema>;

const BeforeAfter = z.object({ en: z.string(), ar: z.string() });

const SummaryDiff = z
  .object({
    before: BeforeAfter,
    after: BeforeAfter,
    skipped: z.boolean(),
  })
  .nullable();

const BulletDiff = z.object({
  experienceId: z.string(),
  bulletId: z.string(),
  before: BeforeAfter,
  after: BeforeAfter,
  failed: z.boolean(),
});

const SkillSuggestion = z.object({
  nameEn: z.string(),
  nameAr: z.string(),
  level: z.enum(['intermediate', 'advanced', 'expert']),
  reason: z.string(),
});

export const EnrichOutputSchema = z.object({
  summary: SummaryDiff,
  bullets: z.array(BulletDiff),
  suggestedSkills: z.array(SkillSuggestion),
  stats: z.object({
    totalCalls: z.number(),
    succeeded: z.number(),
    failed: z.number(),
    durationMs: z.number(),
  }),
});

export type EnrichOutput = z.infer<typeof EnrichOutputSchema>;

// ===== Planner =====

/**
 * Conservative cap on per-enrichment bullet calls. A user with 8 experiences
 * × 10 bullets = 80 enhance calls would blow past any sane latency / cost
 * budget. We cap at 30 and truncate the rest — `truncated` returns to the
 * caller via stats so the UI can warn.
 */
export const MAX_BULLET_CALLS = 30;

/**
 * Server-side pre-cap slicing (mirror of what the orchestrator uses anyway):
 * experiences → first 8 (the schema's max), total bullets across experiences →
 * MAX_BULLET_CALLS, existingSkills → 50, targetKeywords → 30. The API routes
 * apply this BEFORE measuring the request-size cap so a big CV isn't rejected
 * at the door for content the pipeline would truncate regardless. Defensive
 * against malformed bodies — non-array fields become [] and the subsequent
 * EnrichInputSchema.safeParse decides validity.
 */
export function sliceEnrichInput(input: EnrichInput): {
  input: EnrichInput;
  /** Bullets dropped by the slice — the pipeline would never have called the
   *  model for them anyway; the routes surface this in the response so the UI
   *  can keep warning about truncation (plan.truncatedBullets is 0 post-slice). */
  truncatedBullets: number;
} {
  const rawExperiences = Array.isArray(input?.experiences) ? input.experiences : [];
  const totalBullets = rawExperiences.reduce(
    (n, e) => n + (Array.isArray(e?.bullets) ? e.bullets.length : 0),
    0,
  );
  const experiences = rawExperiences.slice(0, 8);
  let bulletBudget = MAX_BULLET_CALLS;
  let keptBullets = 0;
  const slicedExperiences = experiences.map((e) => {
    const bullets = (Array.isArray(e?.bullets) ? e.bullets : []).slice(0, Math.max(0, bulletBudget));
    bulletBudget -= bullets.length;
    keptBullets += bullets.length;
    return { ...e, bullets };
  });
  return {
    input: {
      ...input,
      experiences: slicedExperiences,
      existingSkills: (Array.isArray(input?.existingSkills) ? input.existingSkills : []).slice(0, 50),
      ...(input?.targetKeywords !== undefined
        ? {
            targetKeywords: (Array.isArray(input.targetKeywords) ? input.targetKeywords : []).slice(0, 30),
          }
        : {}),
    },
    truncatedBullets: Math.max(0, totalBullets - keptBullets),
  };
}

/**
 * Pre-flight planner: figures out exactly how many AI calls the enrichment
 * will require so the API route can do a single atomic bulk quota check
 * BEFORE we burn any budget. Returns 0 for any scope flag the caller turned
 * off, and counts the bullets after the MAX_BULLET_CALLS truncation.
 */
export function planEnrichmentCalls(input: EnrichInput): {
  total: number;
  summary: number;
  bullets: number;
  skills: number;
  truncatedBullets: number;
} {
  const summary = input.scope.summary ? 1 : 0;
  const skills = input.scope.skills ? 1 : 0;
  const allBullets = input.scope.bullets
    ? input.experiences.flatMap((e) => e.bullets)
    : [];
  const bullets = Math.min(allBullets.length, MAX_BULLET_CALLS);
  const truncatedBullets = Math.max(0, allBullets.length - bullets);
  return {
    total: summary + skills + bullets,
    summary,
    bullets,
    skills,
    truncatedBullets,
  };
}
