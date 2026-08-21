'use server';

/**
 * cveeez 2.0 — bilingual skills auto-suggester.
 *
 * Given the candidate's job title + experiences (with responsibility bullets),
 * proposes 5-10 missing skills they could add. Each suggestion is bilingual
 * AR + EN. The model is told to look at what the candidate ACTUALLY did, then
 * suggest the skill that work implies — not random skills for the title.
 *
 * Uses Phase 11's translation conventions for AR/EN parity.
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';
import { runStructuredPrompt } from '@/ai/gateway';

// ===== Input =====

const ExperienceLite = z.object({
  jobTitle: z.string(),
  company: z.string().optional(),
  responsibilities: z.array(z.string()).optional(),
});

const SuggestSkillsInputSchema = z.object({
  jobTitleEn: z.string(),
  jobTitleAr: z.string(),
  experiences: z.array(ExperienceLite).max(8),
  existingSkills: z.array(z.string()).max(50).describe('Skills already on the CV — do NOT suggest duplicates'),
  industry: z.string().optional(),
});

export type SuggestSkillsInput = z.infer<typeof SuggestSkillsInputSchema>;

// ===== Output =====

const SkillSuggestion = z.object({
  nameEn: z.string().describe('Skill name in English (industry-standard wording)'),
  nameAr: z.string().describe('Skill name in Arabic (natural CV Arabic, not literal translation)'),
  level: z.enum(['intermediate', 'advanced', 'expert']).describe('Suggested level based on experience evidence'),
  reason: z.string().describe('One-line evidence from the experience that justifies this skill (English)'),
});

const SuggestSkillsOutputSchema = z.object({
  // Lenient lower bound — min(1) made "the CV already covers everything, no
  // gaps" a HARD schema failure that burned 3-4 provider attempts and then
  // 500'd. An empty list is a legitimate, successful answer; the UI decides
  // how to present it.
  suggestions: z.array(SkillSuggestion).min(0).max(12),
});

export type SuggestSkillsOutput = z.infer<typeof SuggestSkillsOutputSchema>;

// ===== Public entrypoint =====

export async function cvV2SuggestSkills(input: SuggestSkillsInput): Promise<SuggestSkillsOutput> {
  return cvV2SuggestSkillsFlow(input);
}

// ===== Prompt + flow =====

const suggestPrompt = ai.definePrompt({
  name: 'cvV2SuggestSkillsPrompt',
  // NO pinned model. The rotation supplies one per attempt from this flow's
  // ladder; pinning here overrode it and nailed every call to gemini-2.5-flash,
  // which production's keys answer 404 on: 'no longer available to new users …
  // use models/gemini-3.6-flash'.
  input: { schema: SuggestSkillsInputSchema },
  output: { schema: SuggestSkillsOutputSchema },
  prompt: `You are a CV skills advisor. Given a candidate's work history, suggest up to 5-10 SPECIFIC skills they should add to their CV that are EVIDENCED by their experiences. If the CV already covers everything the experiences support, return an EMPTY suggestions array — do NOT pad with unjustified skills.

CANDIDATE
Job title: {{{jobTitleEn}}} / {{{jobTitleAr}}}
{{#if industry}}Industry: {{{industry}}}{{/if}}

EXPERIENCES
{{#each experiences}}
- {{jobTitle}}{{#if company}} @ {{company}}{{/if}}
{{#if responsibilities}}
{{#each responsibilities}}    • {{this}}
{{/each}}
{{/if}}
{{/each}}

ALREADY-LISTED SKILLS (do NOT suggest any of these)
{{#each existingSkills}}- {{this}}
{{/each}}

RULES
1. Each suggestion must be JUSTIFIED by something in the experiences. If "Led code reviews" is a bullet, suggest "Code Review" or "Technical Leadership". If "built APIs with Node.js" → "REST API Design" + "Node.js".
2. Output BOTH languages — write each natively, not a translation.
   - "Project Management" → "إدارة المشاريع"
   - "Stakeholder Communication" → "التواصل مع أصحاب المصلحة"
   - "Microservices" → "البنية المعمارية المصغرة" or keep "Microservices" if Latin is normal in Arabic CVs (technologies typically stay Latin)
3. TECHNICAL TERMS STAY IN LATIN SCRIPT — technology/tool/framework/product names, programming languages, and acronyms (Node.js, React, AWS, Kubernetes, PostgreSQL, SQL, …) keep their Latin name in BOTH fields — Arabic CVs use Latin tech names. So nameAr = nameEn for them (ar side: "React", NEVER "رياكت"; "TypeScript", NEVER "تايب سكريبت"). Never transliterate a technical term into Arabic script.
4. Soft skills + methodologies translate naturally: "Agile" / "أجايل", "Mentoring" / "التوجيه", "Technical writing" / "الكتابة التقنية".
5. Suggest a level (intermediate / advanced / expert) based on how the experience hints at depth:
   - One bullet mentions it → "intermediate"
   - Multiple bullets across years → "advanced"
   - Led / architected / scaled → "expert"
6. Do NOT suggest skills already in the existingSkills list (case-insensitive match).
7. Do NOT invent skills the experiences don't support.
8. Order by relevance to the candidate's target job title.

Return ONLY the JSON object.`,
});

const cvV2SuggestSkillsFlow = ai.defineFlow(
  {
    name: 'cvV2SuggestSkillsFlow',
    inputSchema: SuggestSkillsInputSchema,
    outputSchema: SuggestSkillsOutputSchema,
  },
  async (input) => {
    return runStructuredPrompt(suggestPrompt, input, SuggestSkillsOutputSchema, {
      operation: 'cv-v2-suggest-skills',
    });
  },
);
