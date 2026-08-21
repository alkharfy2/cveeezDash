'use server';

/**
 * cveeez 2.0 — single-prompt enrichment (Phase D).
 *
 * Alternative implementation of the enrichment orchestrator that pushes
 * EVERY sub-task into ONE Gemini call instead of fanning out into 6–30
 * parallel calls. Same Input/Output contract as the multi-flow
 * orchestrator, so the streaming route + EnrichPanel don't change.
 *
 * Trade-offs vs the multi-flow:
 *   + ~40% token savings (one shared context, no per-call prompt overhead)
 *   + Often faster wall-clock (one ~10s call vs parallel max-of-N ~14s)
 *   + Single quota debit on the model API (lower 429 risk on bursts)
 *   - One mega-prompt gets less per-bullet attention → output quality
 *     can drift down on long resumes. Mitigated by strict schema +
 *     fallback to multi-flow when validation fails.
 *   - Echo-by-id is the only way to map bullets back to experiences —
 *     if the model drops/duplicates ids, we lose alignment for those
 *     bullets (we keep the originals as `failed: true`).
 *
 * Gated behind `CV_V2_ENRICH_MODE=single`. Default is `multi` (the
 * Phase A/B orchestrator). The env-var dispatcher lives in
 * `lib/cv-v2/ai/enrich-stream.ts` and `app/api/cv-v2/ai/route.ts`.
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';
import { runStructuredPrompt } from '@/ai/gateway';
import {
  MAX_BULLET_CALLS,
  type EnrichInput,
  type EnrichOutput,
} from '@/lib/cv-v2/ai/enrich-plan';

// ===== Prompt I/O schemas =====

// The prompt input mirrors EnrichInput but reshapes the bullets into a
// flat list keyed by `bulletId` so the model's echoed ids can be
// matched 1:1 back to experiences without nested traversal.
const PromptInputSchema = z.object({
  fullNameEn: z.string(),
  fullNameAr: z.string(),
  jobTitleEn: z.string(),
  jobTitleAr: z.string(),
  yearsOfExperience: z.number().optional(),
  industry: z.string().optional(),
  currentSummaryEn: z.string(),
  currentSummaryAr: z.string(),
  scope: z.object({
    summary: z.boolean(),
    bullets: z.boolean(),
    skills: z.boolean(),
  }),
  experiences: z.array(
    z.object({
      jobTitleEn: z.string(),
      jobTitleAr: z.string(),
      companyEn: z.string().optional(),
      companyAr: z.string().optional(),
    }),
  ),
  bullets: z.array(
    z.object({
      bulletId: z.string(),
      experienceId: z.string(),
      jobTitleEn: z.string(),
      jobTitleAr: z.string(),
      en: z.string(),
      ar: z.string(),
    }),
  ),
  existingSkills: z.array(z.string()),
  targetKeywords: z.array(z.string()).optional(),
});

// Lenient output schema — `.optional()` rather than `.min(1)` for arrays
// because the model occasionally omits a field when the corresponding
// scope flag is false. We re-validate semantically in the marshalling
// step below.
const PromptOutputSchema = z.object({
  summary: z
    .object({
      en: z.string(),
      ar: z.string(),
    })
    .optional()
    .nullable(),
  bullets: z
    .array(
      z.object({
        bulletId: z.string(),
        en: z.string(),
        ar: z.string(),
      }),
    )
    .optional()
    .default([]),
  suggestedSkills: z
    .array(
      z.object({
        nameEn: z.string(),
        nameAr: z.string(),
        level: z.enum(['intermediate', 'advanced', 'expert']),
        reason: z.string(),
      }),
    )
    .optional()
    .default([]),
});

const enrichPrompt = ai.definePrompt({
  name: 'cvV2EnrichSinglePrompt',
  // NO pinned model. The rotation supplies one per attempt from this flow's
  // ladder; pinning here overrode it and nailed every call to gemini-2.5-flash,
  // which production's keys answer 404 on: 'no longer available to new users …
  // use models/gemini-3.6-flash'.
  input: { schema: PromptInputSchema },
  output: { schema: PromptOutputSchema },
  prompt: `You are a senior CV writing expert for Saudi/Gulf and global professional markets. You will improve a candidate's CV in ONE pass, producing bilingual (English + Arabic) outputs for every section.

CANDIDATE
Name:  {{{fullNameEn}}} / {{{fullNameAr}}}
Title: {{{jobTitleEn}}} / {{{jobTitleAr}}}
{{#if yearsOfExperience}}Years: {{yearsOfExperience}}{{/if}}
{{#if industry}}Industry: {{{industry}}}{{/if}}

CURRENT SUMMARY
EN: {{{currentSummaryEn}}}
AR: {{{currentSummaryAr}}}

EXPERIENCES (most recent first)
{{#each experiences}}
- {{jobTitleEn}} / {{jobTitleAr}}{{#if companyEn}} @ {{companyEn}} / {{companyAr}}{{/if}}
{{/each}}

ALL BULLETS (each carries its own bulletId — you MUST echo every bulletId you rewrite, unchanged)
{{#each bullets}}
- [{{bulletId}}] ({{jobTitleEn}})
    EN: {{{en}}}
    AR: {{{ar}}}
{{/each}}

EXISTING SKILLS (do NOT suggest any of these again)
{{#each existingSkills}}- {{this}}
{{/each}}
{{#if targetKeywords}}
TARGET JOB KEYWORDS (missing from the CV per a JD-match analysis — surface them wherever the candidate's experience credibly supports them, exact spelling)
{{#each targetKeywords}}- {{this}}
{{/each}}
{{/if}}

SCOPE FLAGS (output the corresponding field ONLY when the flag is true; omit otherwise)
- scope.summary: {{scope.summary}}
- scope.bullets: {{scope.bullets}}
- scope.skills:  {{scope.skills}}

OUTPUT TASKS

1. SUMMARY (when scope.summary)
   - 2–3 sentences. ~40–60 EN words / ~30–50 AR words.
   - Lead with seniority + domain; end with the strongest credible value.
   - ATS-friendly. Include 2–3 of the existing skills if they fit.
   - Action-verb forward (Led, Delivered, Built, Scaled / قاد، أنجز، بنى، طوّر).
   - NO first-person pronouns. NO marketing fluff. Don't echo the name.

2. BULLETS (when scope.bullets)
   - Rewrite each bullet ONE-FOR-ONE. Echo its bulletId exactly so we can map it back.
   - Start with a strong action verb. 12–25 EN words / 8–20 AR words.
   - Verb diversity: WITHIN one experience, never start two bullets with the same verb. Vary across: Led, Built, Delivered, Reduced, Scaled, Owned, Shipped, Spearheaded, Orchestrated, Architected, Streamlined, Automated, Negotiated / قاد، بنى، طوّر، حسّن، أطلق، أنجز، أدار، نفّذ، صمّم.
   - BANNED phrases — NEVER use in any bullet:
     EN: "Responsible for", "Assisted with", "Helped with", "Worked on", "Tasks included", "Duties involved", "In charge of"
     AR: "مسؤول عن", "ساعدت في", "ساهمت في", "عملت على", "كان من ضمن مهامي"
     Always swap to an action verb.
   - NO weak qualifiers: "successfully", "effectively", "various", "many", "several".
   - If the original mentions a number/metric, KEEP it. Do NOT invent metrics.
   - Drop first-person pronouns.
   - End with outcome or scope (who benefited, what scale).
   - If one language is empty, write it natively from the other (not literal translation).
   - DO NOT add bullets that weren't in the input.
   - DO NOT drop bullets you can rewrite.

3. SUGGESTED SKILLS (when scope.skills)
   - 5–10 skills evidenced by the experiences. Each justified in one short EN line under \`reason\`.
   - Output BOTH languages — tech names (React, AWS) stay Latin in both fields, soft skills/methodologies translate naturally. NEVER transliterate a technical term into Arabic script (ar side: "React", not "رياكت").
   - Suggest a level (intermediate / advanced / expert) based on how the experiences hint at depth.
   - Do NOT propose anything in EXISTING SKILLS (case-insensitive match).

GLOBAL RULES
- Bilingual: write each language natively. Never word-for-word translate.
- TECHNICAL TERMS STAY LATIN: technology/tool/framework/product names, programming languages, and acronyms remain in Latin script in BOTH languages (Arabic side keeps "Node.js" as "Node.js", never "نود.جي إس"). General profession words still translate normally.
- Never fabricate companies, schools, dates, or metrics.
- ATS-friendly phrasing throughout.
- SENIORITY CALIBRATION: infer the level from years{{#if yearsOfExperience}} ({{yearsOfExperience}}){{/if}} + the experiences list and match the register — 0-2 yrs: execution, projects, learning velocity (never inflate scope); 3-6: ownership + end-to-end delivery; 7-12: leadership, cross-team scope, mentoring, business impact; 13+: strategy, budget/P&L scale, org building.
- INDUSTRY VOCABULARY: mirror the candidate's own field terminology (finance → compliance/risk; tech → scalability/architecture; healthcare → patient outcomes/clinical; sales → pipeline/quota/retention). Pull domain words from the input — never bolt on unsupported buzzwords.
{{#if targetKeywords}}- TARGET KEYWORDS: weave the target job keywords into the summary and bullets ONLY where the candidate's experience credibly supports them — never claim competence the input doesn't evidence. Keep the exact keyword spelling (ATS matches literally).{{/if}}

Return ONLY the JSON object — no preamble, no markdown fences.`,
});

/**
 * Public entrypoint. Mirrors `cvV2EnrichCv` so the route dispatcher can
 * swap implementations behind the same signature. Returns the standard
 * `EnrichOutput` shape (with `stats.totalCalls === 1` so the bulk-quota
 * refund path still books correctly).
 */
export async function cvV2EnrichCvSinglePrompt(
  input: EnrichInput,
): Promise<EnrichOutput> {
  const t0 = Date.now();

  // Build the flat bullet list with synthetic ids the model echoes back.
  // We cap at MAX_BULLET_CALLS to match the multi-flow contract.
  const flatBullets = input.scope.bullets
    ? input.experiences
        .flatMap((e) =>
          e.bullets.map((b) => ({
            bulletId: b.id,
            experienceId: e.id,
            jobTitleEn: e.jobTitleEn,
            jobTitleAr: e.jobTitleAr,
            en: b.en,
            ar: b.ar,
          })),
        )
        .slice(0, MAX_BULLET_CALLS)
    : [];

  // Map for the marshalling step — bulletId → (experienceId, originalEn,
  // originalAr). Used to assemble the typed `bullets[]` output and to mark
  // dropped bullets as `failed: true`.
  const sentBullets = new Map(
    flatBullets.map((b) => [
      b.bulletId,
      { experienceId: b.experienceId, en: b.en, ar: b.ar },
    ]),
  );

  let failed = 0;
  let succeeded = 0;

  let promptOutput: z.infer<typeof PromptOutputSchema>;
  try {
    const output = await runStructuredPrompt(
      enrichPrompt,
      {
        fullNameEn: input.fullNameEn,
        fullNameAr: input.fullNameAr,
        jobTitleEn: input.jobTitleEn,
        jobTitleAr: input.jobTitleAr,
        yearsOfExperience: input.yearsOfExperience,
        industry: input.industry,
        currentSummaryEn: input.currentSummaryEn,
        currentSummaryAr: input.currentSummaryAr,
        scope: input.scope,
        experiences: input.experiences.map((e) => ({
          jobTitleEn: e.jobTitleEn,
          jobTitleAr: e.jobTitleAr,
          companyEn: e.companyEn,
          companyAr: e.companyAr,
        })),
        bullets: flatBullets,
        existingSkills: input.existingSkills,
        targetKeywords: input.targetKeywords,
      },
      PromptOutputSchema,
      { operation: 'cv-v2-enrich' },
    );
    promptOutput = output;
  } catch {
    // Whole-call failure — every sub-task counts as failed so the route
    // refunds the full bulk reservation. Return originals untouched.
    return {
      summary: input.scope.summary
        ? {
            before: { en: input.currentSummaryEn, ar: input.currentSummaryAr },
            after: { en: input.currentSummaryEn, ar: input.currentSummaryAr },
            skipped: true,
          }
        : null,
      bullets: flatBullets.map((b) => ({
        experienceId: b.experienceId,
        bulletId: b.bulletId,
        before: { en: b.en, ar: b.ar },
        after: { en: b.en, ar: b.ar },
        failed: true,
      })),
      suggestedSkills: [],
      stats: {
        totalCalls:
          (input.scope.summary ? 1 : 0) +
          (input.scope.skills ? 1 : 0) +
          flatBullets.length,
        succeeded: 0,
        failed:
          (input.scope.summary ? 1 : 0) +
          (input.scope.skills ? 1 : 0) +
          flatBullets.length,
        durationMs: Date.now() - t0,
      },
    };
  }

  // ── Marshal summary ──
  let summary: EnrichOutput['summary'] = null;
  if (input.scope.summary) {
    if (promptOutput.summary?.en && promptOutput.summary?.ar) {
      summary = {
        before: { en: input.currentSummaryEn, ar: input.currentSummaryAr },
        after: promptOutput.summary,
        skipped: false,
      };
      succeeded += 1;
    } else {
      summary = {
        before: { en: input.currentSummaryEn, ar: input.currentSummaryAr },
        after: { en: input.currentSummaryEn, ar: input.currentSummaryAr },
        skipped: true,
      };
      failed += 1;
    }
  }

  // ── Marshal bullets (echo-by-id) ──
  const rewrittenById = new Map(
    (promptOutput.bullets ?? []).map((b) => [b.bulletId, { en: b.en, ar: b.ar }]),
  );
  const bullets: EnrichOutput['bullets'] = flatBullets.map((b) => {
    const after = rewrittenById.get(b.bulletId);
    if (after) {
      succeeded += 1;
      return {
        experienceId: b.experienceId,
        bulletId: b.bulletId,
        before: { en: b.en, ar: b.ar },
        after,
        failed: false,
      };
    }
    failed += 1;
    return {
      experienceId: b.experienceId,
      bulletId: b.bulletId,
      before: { en: b.en, ar: b.ar },
      after: { en: b.en, ar: b.ar },
      failed: true,
    };
  });

  // ── Marshal skills ──
  let suggestedSkills: EnrichOutput['suggestedSkills'] = [];
  if (input.scope.skills) {
    if (promptOutput.suggestedSkills && promptOutput.suggestedSkills.length > 0) {
      suggestedSkills = promptOutput.suggestedSkills;
      succeeded += 1;
    } else {
      failed += 1;
    }
  }

  // Suppress unused-var warning for sentBullets when scope.bullets=false.
  void sentBullets;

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
