'use server';
/**
 * Raw client prose → a structured CV extraction.
 *
 * STEP ONE of two. The site's enrichment pipeline is a one-for-one bullet
 * REWRITER — its prompt says, in as many words, "DO NOT add bullets that
 * weren't in the input". Point it at «محاسب خزينه من ٢٠١٧ إلى ٢٠١٩» and it
 * polishes that single line and returns zero achievement bullets. It is the
 * right tool for improving a CV that already exists, and the wrong tool for
 * building one out of WhatsApp scraps.
 *
 * So the pipeline is STRUCTURE → WRITE. This module is structure: it finds the
 * roles, companies and dates hiding in a paragraph and lays them out as rows.
 * Only once the shape is real does the writer have anything to write about.
 *
 * THE PROMPT IS THE SITE'S, near-verbatim (src/ai/flows/cv-from-pdf-text.ts) —
 * a battle-tested parser with a full section-alias table, Arabic handling, and
 * hard anti-fabrication rules. Two things are added, both because the input
 * here is a chat transcript rather than a PDF:
 *   1. a WhatsApp-prose addendum (colloquial, out of order, one line per role)
 *   2. an explicit Latin-digits rule for dates
 *
 * The transport is the DASHBOARD's: makeRotatingGeminiOp, so the call survives
 * a dead key or a cooling model the same way every other flow here does.
 */

import { z, type Genkit } from 'genkit';
import { makeRotatingGeminiOp } from '@/ai/gemini-rotation';
import { PDFImportOutputSchema, type PDFImportOutput } from '@/lib/cv-v2/import/types';

const StructureInputSchema = z.object({
  /** Everything known about the client, flattened into one block of text. */
  rawText: z.string().min(20).max(40_000),
  /** Heading language the moderator is producing the CV in. */
  language: z.enum(['en', 'ar']),
  /** The service's target title, when the task names one. */
  targetJobTitle: z.string().optional(),
});
export type StructureInput = z.infer<typeof StructureInputSchema>;

/**
 * Added to the site's prompt because the source is a conversation, not a
 * document. Every rule here exists because of a real shape seen in the data:
 * «محاسب خزينه من ٢٠١٧ إلى ٢٠١٩» is a whole job on one line with no company,
 * and «في الصور» is a moderator's note that must never become a skill.
 */
const WHATSAPP_ADDENDUM = `
=========================================================================
**SOURCE IS A WHATSAPP CONVERSATION, NOT A PDF. Extra rules:**

A. The text is colloquial, out of order, and mixes the client's words with our
   team's. Attribute facts ONLY to what the CLIENT said about themselves.
   Anything our team wrote (prices, offers, questions, greetings) is NOT CV
   content.

B. **One line often IS one whole job.** «محاسب خزينه من ٢٠١٧ إلى ٢٠١٩» means
   jobTitle="محاسب خزينة", startDate="2017", endDate="2019", company=null.
   Emit it as a real experience entry with a NULL company — never invent an
   employer, and never collapse several such lines into one entry.

C. **Order chronologically, newest first**, even when the client listed them
   in any order or repeated themselves. Merge obvious duplicates of the same
   role; keep genuinely different roles separate.

D. **DATES IN LATIN DIGITS ALWAYS** — write 2017, never ٢٠١٧, even when the
   client typed Arabic-Indic numerals. Downstream date formatting is
   ASCII-only and Arabic-Indic digits silently break the tenure calculation.
   Convert ٠١٢٣٤٥٦٧٨٩ → 0123456789. Keep the client's own month names.

E. **Placeholders are not data.** Text like «[عدد السنوات]», «[Company]»,
   «في الصور», «كما بالمرفقات», «-», «..» is a note or an unfilled template —
   drop it, never copy it into a field.

F. **Voice notes arrive transcribed.** Treat transcribed speech as the
   client's own words, but convert talk into facts: "اشتغلت فترة في شركة كذا
   وكنت باعمل حاجات كتير" yields the company and the role, and its vague
   duties become responsibilities ONLY if the client actually named them.

G. If the client states years of total experience ("خبرة ٩ سنين"), that is NOT
   an experience entry. Ignore it here — the writer uses it in the summary.
=========================================================================
`;

function definePromptFor(aiInstance: Genkit, idx: number) {
  const prompt = aiInstance.definePrompt({
    name: `cvStructureFromText_${idx}`,
    model: 'googleai/gemini-2.5-flash',
    input: { schema: StructureInputSchema },
    output: { schema: PDFImportOutputSchema },
    prompt: `You are a CV parsing specialist. Convert the raw text below — everything we know about one client, gathered from their WhatsApp conversation and any files they sent — into a structured CV object.

**Heading language:** {{{language}}} (field VALUES stay in their original language).
{{#if targetJobTitle}}**Target job title for this order:** {{{targetJobTitle}}}{{/if}}

**Raw text:**
\`\`\`
{{{rawText}}}
\`\`\`
${WHATSAPP_ADDENDUM}
**Hard rules — don't violate any:**

1. **NEVER invent information.** If a field isn't in the text, return null (for strings) or [] (for arrays). Hallucinating fake experience is the worst possible failure.

2. **Preserve the source language of values.** If the client wrote in Arabic, names/companies/skills stay in Arabic. If mixed, preserve each item's original language. (A later step handles translation.)

3. **Don't translate proper nouns.** Job titles, company names, technologies — keep as written.

4. **Bullet points → array entries.** A responsibility like "Built APIs in Node.js" stays as a single string. Don't split mid-sentence.

5. **Dates as the client wrote them, but in Latin digits** — "Jan 2020 - Present" stays as such; "٢٠١٧" becomes "2017". Don't normalize to ISO; the editor formats.

6. **Current job = endDate: "Present"** (English) or "حتى الآن" (Arabic) — match the language of the entry.

7. **Skills: deduplicate + flatten.** Merge every skill-like list into one array. Skill-like headings also include "Areas of Expertise", "Industries", "Domain Expertise", "مجالات الخبرة", "القطاعات".

8. **Order experiences/education most-recent-first.**

9. **confidence (0-1):** 0.9+ when the client stated things clearly; 0.7-0.9 when you had to infer boundaries; below 0.7 when the text was messy or contradictory. Score honestly — the moderator sees this number and it decides how hard they check your work.

10. **SECTION MAPPING — fold everything into the closest field:**
    - **summary** ← any self-description, career objective, الملخص المهني, نبذة
    - **experiences** ← jobs, freelance, consulting, teaching, research, internships, military service, خبرات
    - **education** ← degrees, academic background. Keep the FULL institution string including faculty ("Faculty of Commerce, Ain Shams University").
    - **skills** ← skills, tools, tech, competencies, المهارات
    - **languages** ← languages + proficiency, اللغات
    - **certifications** ← certificates, licences, memberships, الشهادات
    - **courses** ← training, workshops, الدورات
    - **personalInfo** ← nationality, date of birth, marital status, visa status
    - **contactInfo** ← email, phone, location, LinkedIn

11. **unmappedSections:** only for content that genuinely fits nothing above. Should almost always be [].

12. **If the text is clearly NOT about a person's career** (a payment receipt, a pricing chat with no client data), set confidence to 0 and fill nothing.

Return a structured object matching the output schema.`,
  });

  return async (input: StructureInput): Promise<PDFImportOutput> => {
    const { output } = await prompt(input);
    if (!output) throw new Error('cv-structure: empty model output');
    return output;
  };
}

const run = makeRotatingGeminiOp<StructureInput, PDFImportOutput>(
  definePromptFor,
  'cv-structure-from-text',
);

/**
 * Structure a client's raw text into CV fields.
 *
 * Returns null instead of throwing: a failed structuring must degrade to "the
 * moderator structures it by hand", never to a broken page. The caller reports
 * the failure; it does not pretend the client has no experience.
 */
export async function structureCvFromText(input: StructureInput): Promise<PDFImportOutput | null> {
  const parsed = StructureInputSchema.safeParse(input);
  if (!parsed.success) return null;
  try {
    return await run(parsed.data);
  } catch (e) {
    console.error('[cv-structure] failed', e);
    return null;
  }
}
