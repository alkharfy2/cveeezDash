'use server';

/**
 * cveeez 2.0 — bilingual professional summary generator.
 *
 * Given a user's Profile (job title, experiences, education, skills) the
 * model produces a 2-3 sentence professional summary in BOTH Arabic and
 * English. The bilingual output matches cveeez 2.0's BilingualText data
 * model — both languages are written together so the user can review one
 * pass and use either in their CV.
 *
 * Tone: ATS-aware, action-verb forward, quantifies where possible without
 * inventing metrics. Avoids first-person pronouns (CV summaries are
 * implicitly first-person).
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';
import { runStructuredPrompt } from '@/ai/gateway';

// ===== Input shape =====

const ExperienceLite = z.object({
  jobTitle: z.string().describe('Most recent or relevant role title'),
  company: z.string().describe('Company name'),
  yearsAtRole: z.number().optional().describe('Years served (approx)'),
  topAccomplishments: z.array(z.string()).optional().describe('Top 2-3 bullets'),
});

const GenerateSummaryInputSchema = z.object({
  fullNameEn: z.string().describe('Full name in English (for tone calibration only — never echoed in output)'),
  fullNameAr: z.string().describe('Full name in Arabic (for tone calibration only — never echoed in output)'),
  jobTitleEn: z.string().describe('Desired or current job title in English'),
  jobTitleAr: z.string().describe('Desired or current job title in Arabic'),
  yearsOfExperience: z.number().optional().describe('Total professional years (approx)'),
  experiences: z.array(ExperienceLite).max(5).describe('Up to 5 most recent experiences'),
  topSkills: z.array(z.string()).max(10).describe('Top skills (Latin OK)'),
  industry: z.string().optional().describe('Industry / sector if known'),
  targetKeywords: z
    .array(z.string())
    .max(30)
    .optional()
    .describe('Keywords from a target job description to weave in where the experience credibly supports them'),
});

export type GenerateSummaryInput = z.infer<typeof GenerateSummaryInputSchema>;

// ===== Output shape =====

const GenerateSummaryOutputSchema = z.object({
  summaryEn: z.string().describe('2-3 sentence professional summary in English'),
  summaryAr: z.string().describe('2-3 sentence professional summary in Arabic'),
});

export type GenerateSummaryOutput = z.infer<typeof GenerateSummaryOutputSchema>;

// ===== Public entrypoint (Server Action) =====

export async function cvV2GenerateSummary(
  input: GenerateSummaryInput
): Promise<GenerateSummaryOutput> {
  return cvV2GenerateSummaryFlow(input);
}

// ===== Prompt + flow =====

const generatePrompt = ai.definePrompt({
  name: 'cvV2GenerateSummaryPrompt',
  // NO pinned model. The rotation supplies one per attempt from this flow's
  // ladder; pinning here overrode it and nailed every call to gemini-2.5-flash,
  // which production's keys answer 404 on: 'no longer available to new users …
  // use models/gemini-3.6-flash'.
  input: { schema: GenerateSummaryInputSchema },
  output: { schema: GenerateSummaryOutputSchema },
  prompt: `You are a senior CV writing expert who writes for Saudi/Gulf and global professional contexts.

TASK
Produce a polished professional summary in BOTH English and Arabic, based on the candidate's profile below.

CANDIDATE
Job title:           {{{jobTitleEn}}} / {{{jobTitleAr}}}
{{#if yearsOfExperience}}Years of experience: {{yearsOfExperience}}{{/if}}
{{#if industry}}Industry:            {{{industry}}}{{/if}}

EXPERIENCES (most recent first)
{{#each experiences}}
- {{jobTitle}} @ {{company}}{{#if yearsAtRole}} ({{yearsAtRole}}y){{/if}}
{{#if topAccomplishments}}
  Accomplishments:
{{#each topAccomplishments}}    - {{this}}
{{/each}}
{{/if}}
{{/each}}

TOP SKILLS
{{#each topSkills}}- {{this}}
{{/each}}
{{#if targetKeywords}}
TARGET JOB KEYWORDS (from a job description the candidate is applying to)
{{#each targetKeywords}}- {{this}}
{{/each}}
{{/if}}

SENIORITY CALIBRATION
Infer the candidate's level from years of experience{{#if yearsOfExperience}} ({{yearsOfExperience}} years){{/if}} and the experiences list, then match the register:
- 0-2 years (junior): lead with education, projects, technical execution, and learning velocity. NEVER inflate scope — "spearheaded company-wide strategy" on a junior CV reads as fabricated.
- 3-6 years (mid-level): balance hands-on delivery with ownership ("owned", "delivered end-to-end").
- 7-12 years (senior): lead with leadership, cross-team scope, mentoring, and business impact.
- 13+ years (executive): strategy, budget/P&L scale, org building, market-level outcomes.

WRITING RULES
1. Output BOTH languages — do NOT translate one from the other, write each natively.
2. 2-3 sentences each. ~40-60 English words. ~30-50 Arabic words.
3. Lead with seniority / years + domain. End with the candidate's strongest credible value.
4. Use specific industry/skill terminology from the input. Do NOT invent metrics, companies, or schools.
5. Action-verb forward in English (Led / Delivered / Built / Scaled). Use natural Arabic equivalents (قاد، أنجز، بنى، طوّر).
6. Do NOT use first-person pronouns ("I", "أنا"). Do NOT mention the candidate's name. Do NOT add salutations or signoffs.
7. ATS-friendly: include 2-3 of the top skills as inline keywords if they fit naturally.
8. Tone: confident, formal, factual. No marketing fluff ("passionate about", "go-getter", etc.).
9. BANNED phrases — never use any of these:
   EN: "Responsible for", "Assisted with", "Helped with", "Worked on", "Tasks included", "Duties involved", "Hard worker", "Team player", "Detail-oriented"
   AR: "مسؤول عن", "ساعدت في", "عملت على", "ساهمت في"
   Use concrete action verbs and specific outcomes instead.
10. NO weak qualifiers: "successfully", "effectively", "various", "many", "several".
11. INDUSTRY VOCABULARY: mirror the terminology of the candidate's own field (finance → compliance, risk, portfolio; tech → scalability, architecture, uptime; healthcare → patient outcomes, clinical protocols; sales → pipeline, quota, retention). Pull domain words from the candidate's OWN input — never bolt on buzzwords their experience doesn't support.
{{#if targetKeywords}}12. TARGET KEYWORDS: weave in the target job keywords ONLY where the candidate's experiences/skills credibly support them — never claim competence the input doesn't evidence. Prioritize exact keyword spelling (ATS matches literally).{{/if}}

Return ONLY the JSON with summaryEn and summaryAr — no preamble.`,
});

const cvV2GenerateSummaryFlow = ai.defineFlow(
  {
    name: 'cvV2GenerateSummaryFlow',
    inputSchema: GenerateSummaryInputSchema,
    outputSchema: GenerateSummaryOutputSchema,
  },
  async (input) => {
    return runStructuredPrompt(generatePrompt, input, GenerateSummaryOutputSchema, {
      operation: 'cv-v2-summary',
    });
  }
);
