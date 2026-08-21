'use server';

/**
 * cveeez 2.0 — bilingual CV quality audit.
 *
 * Takes a candidate's Profile and returns:
 *   1. an overall score 0-100
 *   2. per-dimension subscores (action verbs, quantification, clarity,
 *      bilingual completeness, length, structure)
 *   3. 3-5 concrete, prioritized improvement suggestions
 *
 * Each suggestion is bilingual so it works for both AR and EN users. The
 * suggestions are CONCRETE ("rewrite responsibility #2 of Acme to start with
 * a verb"), not generic ("be more concise") — so the user can act on them.
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';
import { runStructuredPrompt } from '@/ai/gateway';

// ===== Input =====

const ExperienceLite = z.object({
  jobTitleEn: z.string(),
  jobTitleAr: z.string(),
  companyEn: z.string(),
  companyAr: z.string(),
  startDate: z.string(),
  endDate: z.string(),
  responsibilitiesEn: z.array(z.string()),
  responsibilitiesAr: z.array(z.string()),
});

const AuditInputSchema = z.object({
  fullNameEn: z.string(),
  fullNameAr: z.string(),
  jobTitleEn: z.string(),
  jobTitleAr: z.string(),
  summaryEn: z.string(),
  summaryAr: z.string(),
  experiences: z.array(ExperienceLite).max(8),
  skillCount: z.number(),
  educationCount: z.number(),
  hasPhoto: z.boolean(),
  hasContact: z.boolean(),
});

export type AuditInput = z.infer<typeof AuditInputSchema>;

// ===== Output =====

const DimensionScore = z.object({
  name: z.string().describe('Dimension name (English)'),
  nameAr: z.string().describe('Dimension name (Arabic)'),
  score: z.number().min(0).max(100).describe('Subscore 0-100'),
  comment: z.string().describe('One sentence explanation (English)'),
  commentAr: z.string().describe('One sentence explanation (Arabic)'),
});

const Suggestion = z.object({
  priority: z.number().min(1).max(5).describe('1 = highest priority'),
  textEn: z.string().describe('Actionable suggestion in English'),
  textAr: z.string().describe('Actionable suggestion in Arabic'),
});

// NOTE: array bounds are intentionally LENIENT (min(1)). A hard `.min(4)`
// made the whole flow throw whenever the model returned, say, 3 dimensions —
// a transient model quirk turning into a user-facing failure. The UI renders
// any non-empty list fine, so we only keep a sane upper bound.
const AuditOutputSchema = z.object({
  overallScore: z.number().min(0).max(100).describe('Overall CV quality 0-100'),
  dimensions: z.array(DimensionScore).min(1).max(8).describe('Per-dimension scores (aim for 4-7)'),
  suggestions: z.array(Suggestion).min(1).max(8).describe('Top prioritized improvements (aim for 3-5)'),
});

export type AuditOutput = z.infer<typeof AuditOutputSchema>;

// ===== Public entrypoint =====

export async function cvV2AuditResume(input: AuditInput): Promise<AuditOutput> {
  return cvV2AuditResumeFlow(input);
}

// ===== Prompt + flow =====

const auditPrompt = ai.definePrompt({
  name: 'cvV2AuditResumePrompt',
  // NO pinned model. The rotation supplies one per attempt from this flow's
  // ladder; pinning here overrode it and nailed every call to gemini-2.5-flash,
  // which production's keys answer 404 on: 'no longer available to new users …
  // use models/gemini-3.6-flash'.
  input: { schema: AuditInputSchema },
  output: { schema: AuditOutputSchema },
  prompt: `You are a senior CV reviewer for the Saudi/Gulf and global markets. You audit a candidate's CV and return a structured quality score + actionable improvements.

CANDIDATE
Name:      {{{fullNameEn}}} / {{{fullNameAr}}}
Title:     {{{jobTitleEn}}} / {{{jobTitleAr}}}
Summary:   EN: {{{summaryEn}}}
           AR: {{{summaryAr}}}
Has photo:   {{hasPhoto}}
Has contact: {{hasContact}}
Skill count:     {{skillCount}}
Education count: {{educationCount}}

EXPERIENCES
{{#each experiences}}
- {{jobTitleEn}} / {{jobTitleAr}} @ {{companyEn}} / {{companyAr}} ({{startDate}} → {{endDate}})
  EN bullets:
  {{#each responsibilitiesEn}}    • {{this}}
  {{/each}}
  AR bullets:
  {{#each responsibilitiesAr}}    • {{this}}
  {{/each}}
{{/each}}

SCORING DIMENSIONS (score each 0-100)
1. "Action verbs"          / "أفعال العمل"        — do bullets start with strong verbs?
2. "Quantification"        / "القياس بالأرقام"     — are achievements backed by numbers?
3. "Clarity"               / "الوضوح"              — concise, unambiguous CV prose?
4. "Bilingual completeness"/ "اكتمال اللغتين"      — both AR and EN equally filled and natural?
5. "Length & balance"      / "الطول والتوازن"      — neither bloated nor sparse?
6. "Structure & contact"   / "البنية والاتصال"    — photo, contact, skills, education present?

SCORING GUIDANCE
- The overall score is roughly the weighted average of dimensions, with bilingual completeness weighted 1.5x (it's our differentiator).
- Be honest. A bare CV scores 30-50. A polished, quantified, bilingual CV scores 80+.
- Empty fields count against the relevant dimension.

SUGGESTIONS (3-5)
- Each suggestion must be CONCRETE — name the exact section, role, or bullet.
- Order by priority (1 = highest impact).
- Write each suggestion natively in BOTH English and Arabic — not a machine translation.
- Avoid generic advice ("be specific"). Say WHERE to be specific.

Return ONLY the JSON object.`,
});

const cvV2AuditResumeFlow = ai.defineFlow(
  {
    name: 'cvV2AuditResumeFlow',
    inputSchema: AuditInputSchema,
    outputSchema: AuditOutputSchema,
  },
  async (input) => {
    return runStructuredPrompt(auditPrompt, input, AuditOutputSchema, {
      operation: 'cv-v2-audit',
    });
  },
);
