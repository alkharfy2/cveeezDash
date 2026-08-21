'use server';

/**
 * cveeez 2.0 — CV-context-aware AR ↔ EN translator.
 *
 * Used by the bilingual editor fields to fill the empty side from the filled
 * side. NOT a generic translator — the model is told the text is a CV field
 * (job title, bullet, summary, skill, etc.) so the output uses natural CV prose
 * in the target language, not a word-for-word mirror.
 *
 * Example: "Senior Software Engineer" → "مهندس برمجيات أول" (not "مهندس برمجيات كبير" which is a literal mistake).
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';
import { runStructuredPrompt } from '@/ai/gateway';

// ===== Input =====

const TranslateInputSchema = z.object({
  text: z.string().describe('The source text to translate'),
  from: z.enum(['ar', 'en']).describe('Source language'),
  to: z.enum(['ar', 'en']).describe('Target language'),
  fieldKind: z
    .enum([
      'jobTitle',
      'company',
      'location',
      'summary',
      'responsibility',
      'skill',
      'degree',
      'institution',
      'description',
      'name',
      'other',
    ])
    .describe('What CV field this is — drives idiomatic phrasing'),
});

export type TranslateInput = z.infer<typeof TranslateInputSchema>;

// ===== Output =====

const TranslateOutputSchema = z.object({
  text: z.string().describe('Translated text in the target language'),
});

export type TranslateOutput = z.infer<typeof TranslateOutputSchema>;

// ===== Public entrypoint =====

export async function cvV2TranslateText(input: TranslateInput): Promise<TranslateOutput> {
  return cvV2TranslateTextFlow(input);
}

// ===== Prompt + flow =====

const translatePrompt = ai.definePrompt({
  name: 'cvV2TranslateTextPrompt',
  // NO pinned model. The rotation supplies one per attempt from this flow's
  // ladder; pinning here overrode it and nailed every call to gemini-2.5-flash,
  // which production's keys answer 404 on: 'no longer available to new users …
  // use models/gemini-3.6-flash'.
  input: { schema: TranslateInputSchema },
  output: { schema: TranslateOutputSchema },
  prompt: `You are a bilingual CV writing expert (Arabic ↔ English) for the Saudi/Gulf market.

TASK
Translate the SOURCE TEXT below into {{{to}}}. This is a CV field of type "{{{fieldKind}}}".

SOURCE ({{{from}}}): {{{text}}}

TRANSLATION RULES
1. Write natural CV prose in {{{to}}} — never a word-for-word translation.
2. Use the idiomatic CV vocabulary of the target language. Examples:
   - "Senior Engineer" → "مهندس أول" (NOT "مهندس كبير")
   - "Led" → "قاد" / "lead" (use present perfect or simple past as natural)
   - "Bachelor of Science" → "بكالوريوس العلوم"
   - "نقاط القوة" → "Strengths" / "Key Strengths"
3. Preserve any concrete numbers, percentages, company/product names, technology names (Node.js, AWS, etc.) exactly.
4. Do NOT add or remove information. Translate, don't elaborate.
5. Match the length — if the source is one phrase, the output is one phrase. Not a sentence.
6. For Arabic, prefer Modern Standard Arabic, no diacritics, no tatweel (ـ).
7. For job titles / single-noun fields, the output should be a single phrase, NOT a sentence.

Return ONLY the translated text in the "text" field.`,
});

const cvV2TranslateTextFlow = ai.defineFlow(
  {
    name: 'cvV2TranslateTextFlow',
    inputSchema: TranslateInputSchema,
    outputSchema: TranslateOutputSchema,
  },
  async (input) => {
    return runStructuredPrompt(translatePrompt, input, TranslateOutputSchema, {
      operation: 'cv-v2-translate',
    });
  },
);
