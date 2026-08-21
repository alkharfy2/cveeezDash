'use server';

/**
 * cveeez 2.0 — bilingual cover letter generator.
 *
 * Takes the candidate's CV profile and an optional job description, returns
 * a polished cover letter in BOTH English and Arabic. The two versions are
 * written natively (each is real CV prose in its language), not a machine
 * translation of the other.
 *
 * When a job description is provided, the letter references it directly
 * (the model is told to mirror the JD's vocabulary). Otherwise the letter
 * is generic-applicable.
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';
import { runStructuredPrompt } from '@/ai/gateway';

// ===== Input =====

const ExperienceLite = z.object({
  jobTitle: z.string(),
  company: z.string(),
  topAccomplishments: z.array(z.string()).optional(),
});

const CoverLetterInputSchema = z.object({
  fullNameEn: z.string(),
  fullNameAr: z.string(),
  jobTitleEn: z.string(),
  jobTitleAr: z.string(),
  yearsOfExperience: z.number().optional(),
  topSkills: z.array(z.string()).max(10),
  experiences: z.array(ExperienceLite).max(3).describe('Top 3 most recent / relevant'),
  targetCompanyEn: z.string().optional().describe('Company being applied to (English)'),
  targetCompanyAr: z.string().optional().describe('Company being applied to (Arabic)'),
  jobDescription: z.string().optional().describe('Full job description (may be in either language)'),
  tone: z.enum(['formal', 'enthusiastic', 'concise']).default('formal'),
  // Computed in the flow — true when EITHER company name side is present, so the
  // "APPLYING TO" block renders for an Arabic-only company too (gating on
  // targetCompanyEn alone dropped the company when only Arabic was provided).
  hasTargetCompany: z.boolean().optional(),
});

export type CoverLetterInput = z.infer<typeof CoverLetterInputSchema>;

// ===== Output =====

const CoverLetterOutputSchema = z.object({
  letterEn: z.string().describe('Cover letter in English (3-4 paragraphs)'),
  letterAr: z.string().describe('Cover letter in Arabic (3-4 paragraphs)'),
});

export type CoverLetterOutput = z.infer<typeof CoverLetterOutputSchema>;

// ===== Public entrypoint =====

export async function cvV2GenerateCoverLetter(input: CoverLetterInput): Promise<CoverLetterOutput> {
  return cvV2GenerateCoverLetterFlow(input);
}

// ===== Prompt + flow =====

const coverLetterPrompt = ai.definePrompt({
  name: 'cvV2GenerateCoverLetterPrompt',
  // NO pinned model. The rotation supplies one per attempt from this flow's
  // ladder; pinning here overrode it and nailed every call to gemini-2.5-flash,
  // which production's keys answer 404 on: 'no longer available to new users …
  // use models/gemini-3.6-flash'.
  input: { schema: CoverLetterInputSchema },
  output: { schema: CoverLetterOutputSchema },
  prompt: `You are a senior career writing coach who writes bilingual cover letters for the Saudi/Gulf and global professional markets.

CANDIDATE
Name:                {{{fullNameEn}}} / {{{fullNameAr}}}
Target role:         {{{jobTitleEn}}} / {{{jobTitleAr}}}
{{#if yearsOfExperience}}Years of experience: {{yearsOfExperience}}{{/if}}

TOP SKILLS
{{#each topSkills}}- {{this}}
{{/each}}

EXPERIENCES (most recent)
{{#each experiences}}
- {{jobTitle}} @ {{company}}
{{#if topAccomplishments}}
{{#each topAccomplishments}}    • {{this}}
{{/each}}
{{/if}}
{{/each}}

{{#if hasTargetCompany}}APPLYING TO
{{{targetCompanyEn}}} / {{{targetCompanyAr}}}
{{/if}}

{{#if jobDescription}}JOB DESCRIPTION
{{{jobDescription}}}
{{/if}}

TONE
{{tone}}

WRITING RULES
1. Output BOTH languages — write each natively, not a translation. The two letters communicate the same value but read naturally in their language.
2. 3-4 paragraphs each. EN: ~180-260 words. AR: ~150-230 words.
3. Paragraph structure:
   - Opening: who you are + the role you're applying for + a single sentence on why you're the right fit.
   - Body 1: your most relevant accomplishment(s), quantified if available. Pull from the experiences list — do NOT invent metrics.
   - Body 2: skills + (if a JD is provided) explicit alignment with what the JD asks for.
   - Closing: enthusiasm to interview + thank you. No salutation/signoff line.
4. {{#if jobDescription}}Use vocabulary from the JD where it fits. Echo their phrasing of duties/qualifications.{{/if}}
5. Tone calibration:
   - "formal": measured, professional, conservative phrasing. Default for Saudi/Gulf corporate roles.
   - "enthusiastic": warm and engaged, but still professional. Good for product/startup roles.
   - "concise": shorter (~120 words EN / ~100 AR), tight, no filler.
6. No first-person plural ("we"), no marketing fluff, no "I am passionate about" clichés.
7. SENIORITY CALIBRATION: infer the level from years of experience + the experiences list and match the register — junior (0-2 yrs): eagerness to contribute, projects, execution (never inflate scope); mid (3-6): ownership and delivered results; senior (7-12): leadership, scope, business impact; executive (13+): strategy, scale, organizational outcomes.
8. Do NOT include "Dear [Hiring Manager]" or "Sincerely, [Name]" — those are template chrome that the user will paste in. Just the body paragraphs.
9. For Arabic: Modern Standard Arabic, no tatweel (ـ), no diacritics. Right tone for a formal application.

Return ONLY the JSON object with letterEn and letterAr.`,
});

const cvV2GenerateCoverLetterFlow = ai.defineFlow(
  {
    name: 'cvV2GenerateCoverLetterFlow',
    inputSchema: CoverLetterInputSchema,
    outputSchema: CoverLetterOutputSchema,
  },
  async (input) => {
    const enriched = {
      ...input,
      hasTargetCompany: !!(input.targetCompanyEn?.trim() || input.targetCompanyAr?.trim()),
    };
    return runStructuredPrompt(coverLetterPrompt, enriched, CoverLetterOutputSchema, {
      operation: 'cv-v2-cover-letter',
    });
  },
);
