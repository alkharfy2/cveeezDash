'use server';

/**
 * cveeez 2.0 — bilingual responsibility/bullet enhancer.
 *
 * Takes a single bilingual responsibility line and rewrites it to be more
 * impactful, action-verb-led, and quantified where the original implies it.
 *
 * Does NOT invent metrics. If the input doesn't mention numbers, the output
 * doesn't either. The job is to elevate phrasing, not fabricate evidence.
 * Instead of fabricating, the flow returns a `metricQuestion` asking the
 * candidate for the one real number that would strengthen the bullet; the
 * answer comes back through `userMetric` on a follow-up call.
 *
 * Both languages are processed together so the wording stays in sync — a
 * common pain point when users edit one language and forget the other.
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';
import { runStructuredPrompt } from '@/ai/gateway';

// ===== Input =====

const EnhanceBulletInputSchema = z.object({
  bulletEn: z.string().describe('The English version of the bullet (may be empty)'),
  bulletAr: z.string().describe('The Arabic version of the bullet (may be empty)'),
  jobTitleEn: z.string().describe('Job title context (English)'),
  jobTitleAr: z.string().describe('Job title context (Arabic)'),
  companyEn: z.string().optional().describe('Company name (English)'),
  companyAr: z.string().optional().describe('Company name (Arabic)'),
  userMetric: z
    .string()
    .optional()
    .describe('A REAL metric the candidate supplied for this bullet (e.g. "30%", "team of 5", "SAR 2M") — weave it in'),
  targetKeywords: z
    .array(z.string())
    .max(30)
    .optional()
    .describe('Keywords from a target job description to use where the bullet credibly supports them'),
});

export type EnhanceBulletInput = z.infer<typeof EnhanceBulletInputSchema>;

// ===== Output =====

const EnhanceBulletOutputSchema = z.object({
  bulletEn: z.string().describe('Enhanced English bullet'),
  bulletAr: z.string().describe('Enhanced Arabic bullet'),
  // Metric elicitation: quantified bullets are the single biggest CV-strength
  // lever, but we NEVER invent numbers — instead the model asks the candidate
  // for the one number that would make THIS bullet stronger. The UI shows the
  // question inline; the answer comes back via `userMetric` on a second call.
  //
  // REQUIRED strings (not optional/nullable) with `.default('')`: Gemini
  // structured output silently omits optional/nullable fields, so the question
  // never reached the client. Making them required-with-default forces the
  // model to consciously decide — empty string when already quantified, a real
  // question otherwise. `.default('')` still guarantees the field exists even
  // if a fallback provider drops it, so Zod never throws on a missing key.
  metricQuestionEn: z
    .string()
    .default('')
    .describe('REQUIRED. A short question (English) asking for the single most impactful missing number for this bullet. Empty string ONLY when the bullet already contains an explicit number/%/currency.'),
  metricQuestionAr: z
    .string()
    .default('')
    .describe('REQUIRED. The same question in Arabic. Empty string only when already quantified.'),
});

export type EnhanceBulletOutput = z.infer<typeof EnhanceBulletOutputSchema>;

// ===== Public entrypoint =====

export async function cvV2EnhanceBullet(
  input: EnhanceBulletInput
): Promise<EnhanceBulletOutput> {
  return cvV2EnhanceBulletFlow(input);
}

// ===== Prompt + flow =====

const enhancePrompt = ai.definePrompt({
  name: 'cvV2EnhanceBulletPrompt',
  // NO pinned model. The rotation supplies one per attempt from this flow's
  // ladder; pinning here overrode it and nailed every call to gemini-2.5-flash,
  // which production's keys answer 404 on: 'no longer available to new users …
  // use models/gemini-3.6-flash'.
  input: { schema: EnhanceBulletInputSchema },
  output: { schema: EnhanceBulletOutputSchema },
  prompt: `You are a senior CV writing coach. Rewrite a single experience-bullet to be more impactful.

CONTEXT
Role: {{{jobTitleEn}}} / {{{jobTitleAr}}}
{{#if companyEn}}Company: {{{companyEn}}} / {{{companyAr}}}{{/if}}

ORIGINAL BULLET
EN: {{{bulletEn}}}
AR: {{{bulletAr}}}
{{#if userMetric}}
CANDIDATE-SUPPLIED METRIC (real, provided by the candidate — integrate it naturally)
{{{userMetric}}}
{{/if}}
{{#if targetKeywords}}
TARGET JOB KEYWORDS (use exact spelling where the bullet credibly supports one)
{{#each targetKeywords}}- {{this}}
{{/each}}
{{/if}}

REWRITE RULES
1. Output BOTH English and Arabic versions. They must match in meaning but read naturally in each language.
2. Start with a strong action verb. EN: Led, Built, Delivered, Reduced, Scaled, Owned, Shipped, Spearheaded, Orchestrated, Architected, Streamlined, Automated, Negotiated. AR: قاد، بنى، طوّر، حسّن، أطلق، أنجز، أدار، نفّذ، صمّم، أسّس.
3. Keep the bullet 1 sentence, 12-25 English words / 8-20 Arabic words.
4. If the original mentions specific numbers / metrics / counts, KEEP them (or improve their phrasing). Do NOT add metrics that weren't in the original — the ONLY exception is a CANDIDATE-SUPPLIED METRIC above, which is real and MUST be woven in naturally (as an outcome, scope, or scale — not bolted on).
5. If the original is vague ("worked on the team"), make it more concrete using the role/company context — but never invent specifics.
6. Drop first-person pronouns ("I", "we", "أنا"، "نحن").
7. End with a clear outcome or scope (who benefited, what improved, what scale).
8. If one of the languages is empty, translate the other natively (don't word-for-word translate — natural CV prose).
9. BANNED phrases — NEVER use these in either language. They scream "weak CV" to recruiters and tank ATS scoring:
   EN: "Responsible for", "Assisted with", "Helped with", "Worked on", "Tasks included", "Duties involved", "In charge of", "Took part in"
   AR: "مسؤول عن", "مسؤولة عن", "ساعدت في", "ساهمت في", "عملت على", "اشتركت في", "كان من ضمن مهامي", "من واجباتي"
   Always replace with an action verb from rule #2.
10. NO weak qualifiers: "successfully", "effectively", "various", "many", "several" — they add no information and waste bullet length.
11. METRIC QUESTION (metricQuestionEn / metricQuestionAr) — you MUST output BOTH fields every time:
    - A bullet counts as "quantified" ONLY if it contains an explicit digit, percentage, currency amount, or a spelled-out count — e.g. "30%", "5 people", "SAR 2M", "12 campaigns", "three teams". Vague impact words are NOT quantification: "increased", "improved", "reduced", "boosted", "grew", "multiple", "several", "many", "various", "significant" all still count as NOT quantified.
    - If the bullet already contains an explicit number (or a CANDIDATE-SUPPLIED METRIC was given above): set BOTH metricQuestionEn and metricQuestionAr to an empty string "".
    - Otherwise (no explicit number): write ONE short, specific question in each language asking for the single most impactful number for THIS bullet — pick the dimension that matters most for the role (team size, % improvement, revenue/budget, users/customers served, time saved, volume handled). Examples: "How many people were on the team you led?" / "كم شخصًا كان في الفريق الذي قدته؟", "By roughly what % did conversion improve?" / "بكم % تقريبًا تحسّنت معدلات التحويل؟". The question must be answerable with a single number the candidate actually knows.

Return ONLY the JSON with bulletEn, bulletAr, metricQuestionEn, metricQuestionAr fields (all four always present).`,
});

const cvV2EnhanceBulletFlow = ai.defineFlow(
  {
    name: 'cvV2EnhanceBulletFlow',
    inputSchema: EnhanceBulletInputSchema,
    outputSchema: EnhanceBulletOutputSchema,
  },
  async (input) => {
    return runStructuredPrompt(enhancePrompt, input, EnhanceBulletOutputSchema, {
      operation: 'cv-v2-enhance-bullet',
    });
  }
);
