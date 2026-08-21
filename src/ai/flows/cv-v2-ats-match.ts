'use server';

/**
 * cveeez 2.0 — ATS Job-Description Match analyzer.
 *
 * Given the user's CV profile + a pasted job description, returns:
 *   1. a match score 0-100 (how well the CV aligns with the JD)
 *   2. matched keywords (present in BOTH CV and JD)
 *   3. missing keywords (in the JD but NOT in the CV — the gap)
 *   4. coverage by JD section: skills, experience, responsibilities
 *   5. bilingual advice on how to close the gap
 *
 * This is the natural complement to Phase 12 (Audit, no JD) and Phase 13
 * (Cover Letter, uses JD for prose). Here the JD is matched directly.
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';
import { runStructuredPrompt } from '@/ai/gateway';

// ===== Input =====

const ExperienceLite = z.object({
  jobTitle: z.string(),
  company: z.string(),
  responsibilities: z.array(z.string()).optional(),
});

const AtsMatchInputSchema = z.object({
  jobDescription: z.string().min(20).describe('The full job description text'),
  jdLanguage: z.enum(['ar', 'en', 'auto']).default('auto'),
  cvJobTitleEn: z.string(),
  cvJobTitleAr: z.string(),
  cvSummary: z.string().describe('Summary in whichever language is filled (or both joined)'),
  cvSkills: z.array(z.string()).max(40).describe('All skills (bilingual joined)'),
  cvExperiences: z.array(ExperienceLite).max(8),
});

export type AtsMatchInput = z.infer<typeof AtsMatchInputSchema>;

// ===== Output =====

const KeywordEntry = z.object({
  term: z.string().describe('The keyword/phrase'),
  importance: z.enum(['high', 'medium', 'low']).describe('How critical it is in the JD'),
});

const SectionCoverage = z.object({
  name: z.string().describe('Section name (English)'),
  nameAr: z.string().describe('Section name (Arabic)'),
  coverage: z.number().min(0).max(100).describe('% of this section the CV covers'),
});

const AtsMatchOutputSchema = z.object({
  matchScore: z.number().min(0).max(100).describe('Overall match 0-100'),
  matched: z.array(KeywordEntry).max(20).describe('Keywords present in both CV and JD'),
  missing: z.array(KeywordEntry).max(20).describe('Keywords in JD but NOT in CV (the gap)'),
  sectionCoverage: z.array(SectionCoverage).min(1).max(8).describe('Per-section match % (aim for 3-5)'),
  adviceEn: z.string().describe('1-2 paragraph advice on closing the gap (English)'),
  adviceAr: z.string().describe('Same advice in Arabic, written natively'),
});

export type AtsMatchOutput = z.infer<typeof AtsMatchOutputSchema>;

// ===== Public entrypoint =====

export async function cvV2AtsMatch(input: AtsMatchInput): Promise<AtsMatchOutput> {
  return cvV2AtsMatchFlow(input);
}

// ===== Prompt + flow =====

const atsPrompt = ai.definePrompt({
  name: 'cvV2AtsMatchPrompt',
  // NO pinned model. The rotation supplies one per attempt from this flow's
  // ladder; pinning here overrode it and nailed every call to gemini-2.5-flash,
  // which production's keys answer 404 on: 'no longer available to new users …
  // use models/gemini-3.6-flash'.
  input: { schema: AtsMatchInputSchema },
  output: { schema: AtsMatchOutputSchema },
  prompt: `You are an ATS (Applicant Tracking System) analyst. You compare a candidate's CV to a target job description and produce a match report.

CANDIDATE CV
Title:     {{{cvJobTitleEn}}} / {{{cvJobTitleAr}}}
Summary:   {{{cvSummary}}}
Skills:    {{#each cvSkills}}{{this}}, {{/each}}

EXPERIENCES
{{#each cvExperiences}}
- {{jobTitle}} @ {{company}}
{{#if responsibilities}}
{{#each responsibilities}}    • {{this}}
{{/each}}
{{/if}}
{{/each}}

JOB DESCRIPTION (declared language: {{jdLanguage}})
{{{jobDescription}}}

ANALYSIS RULES
1. KEYWORD LANGUAGE — the declared JD language above is "{{jdLanguage}}":
   - "ar" → return every matched/missing keyword term in Arabic exactly as the JD phrases it.
   - "en" → return every matched/missing keyword term in English exactly as the JD phrases it.
   - "auto" → infer the JD's language from its text and use THAT language for the keyword terms.
   Never translate keywords out of the JD's language (ATS systems match the JD's literal wording). Technology names/acronyms keep their original (usually Latin) spelling regardless.
2. The CV's content may be in either language too. A skill matches if it appears in EITHER the AR or EN side of the CV.
3. Keywords are: technologies, tools, certifications, role titles, methodologies, specific domains, years-of-experience requirements, soft-skills phrased as competencies.
4. Importance:
   - "high": appears in the requirements / must-haves section
   - "medium": appears in responsibilities or nice-to-haves
   - "low": appears only in the company description / culture
5. The match score reflects: % of high-importance JD keywords present in CV + weighted bonus for matched experience + penalty for major missing requirements.
6. sectionCoverage breaks down match by: "Required skills", "Experience requirements", "Responsibilities alignment", "Education/Cert requirements" (omit "Education/Cert" if the JD doesn't mention any).
7. Bilingual advice (~80-120 words each):
   - Reference the SPECIFIC missing keywords
   - Suggest how to surface them (add to skills, mention in a bullet, etc.)
   - Don't invent information — only suggest things the candidate could plausibly add given the CV
8. Section names in BOTH languages with appropriate translations:
   - "Required skills" / "المهارات المطلوبة"
   - "Experience requirements" / "متطلبات الخبرة"
   - "Responsibilities alignment" / "توافق المسؤوليات"
   - "Education / Certifications" / "التعليم والشهادات"

Return ONLY the JSON.`,
});

const cvV2AtsMatchFlow = ai.defineFlow(
  {
    name: 'cvV2AtsMatchFlow',
    inputSchema: AtsMatchInputSchema,
    outputSchema: AtsMatchOutputSchema,
  },
  async (input) => {
    return runStructuredPrompt(atsPrompt, input, AtsMatchOutputSchema, {
      operation: 'cv-v2-ats-match',
    });
  },
);
