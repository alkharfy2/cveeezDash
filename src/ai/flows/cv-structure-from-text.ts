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
import { runStructuredWithFallback } from '@/lib/cv-v2/ai/structured-fallback';
import { CV_STRUCTURE_MODELS } from '@/lib/cv-v2/ai/models';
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
 * The reduced shape the FALLBACK provider is asked for — see `fallbackSchema`
 * below. Everything here is a field the CV pipeline actually reads; everything
 * omitted is filled by the real schema's defaults.
 */
const LenientStructureSchema = z.object({
  fullName: z.string().nullish(),
  jobTitle: z.string().nullish(),
  summary: z.string().nullish(),
  email: z.string().nullish(),
  phone: z.string().nullish(),
  location: z.string().nullish(),
  linkedin: z.string().nullish(),
  experiences: z.array(z.object({
    jobTitle: z.string().nullish(),
    company: z.string().nullish(),
    startDate: z.string().nullish(),
    endDate: z.string().nullish(),
    responsibilities: z.array(z.string()).nullish().transform((v) => v ?? []),
  })).nullish(),
  education: z.array(z.object({
    degree: z.string().nullish(),
    institution: z.string().nullish(),
    endDate: z.string().nullish(),
  })).nullish(),
  skills: z.array(z.string()).nullish(),
  languages: z.array(z.object({
    name: z.string(),
    proficiency: z.string().nullish(),
  })).nullish(),
  confidence: z.number().nullish(),
});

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
    // NO pinned model. The rotation supplies one per attempt from this flow's
    // ladder (CV_*_MODELS); pinning here overrode that and nailed every call to
    // gemini-2.5-flash, which production's keys answer 404 on.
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
  // Flash ladder: this call transcribes, it does not judge. See ai/models.ts.
  CV_STRUCTURE_MODELS,
);

/**
 * Structure a client's raw text into CV fields.
 *
 * Returns null instead of throwing: a failed structuring must degrade to "the
 * moderator structures it by hand", never to a broken page. The caller reports
 * the failure; it does not pretend the client has no experience.
 */
export async function structureCvFromText(
  input: StructureInput,
  /** Ceiling on the key rotation. NOT part of the Zod input: it is transport
   * tuning, and anything in that schema is rendered into the model prompt. */
  opts?: { primaryBudgetMs?: number },
): Promise<PDFImportOutput | null> {
  const parsed = StructureInputSchema.safeParse(input);
  if (!parsed.success) return null;
  const i = parsed.data;

  return runStructuredWithFallback<PDFImportOutput>({
    label: 'cv-structure',
    primaryBudgetMs: opts?.primaryBudgetMs,
    primary: () => run(i),
    schema: PDFImportOutputSchema,
    /**
     * What the fallback is actually asked for.
     *
     * Measured twice on real data: llama-3.3-70b produced a correct extraction
     * both times and was rejected both times over two fields NOTHING
     * downstream reads — `certifications[0]` / `courses[0]` returned as a
     * string instead of an object, and a null where `dateOfBirthCalendar`
     * wanted an enum. A whole CV thrown away over decoration.
     *
     * So the degraded path asks only for what the pipeline consumes. Fewer
     * required fields, fewer ways for a weaker model to trip, and the rest is
     * filled below by the real schema's own defaults.
     */
    fallbackSchema: LenientStructureSchema,
    adapt: (lenient) => {
      const l = lenient as z.infer<typeof LenientStructureSchema>;
      // Parsed through the REAL schema so the result is indistinguishable from
      // the primary path's — every consumer sees one shape, always.
      return PDFImportOutputSchema.parse({
        fullName: l.fullName ?? null,
        jobTitle: l.jobTitle ?? null,
        summary: l.summary ?? null,
        contactInfo: {
          email: l.email ?? null,
          phone: l.phone ?? null,
          location: l.location ?? null,
          linkedin: l.linkedin ?? null,
          website: null,
          github: null,
        },
        experiences: (l.experiences ?? []).map((e) => ({
          jobTitle: e.jobTitle ?? null,
          company: e.company ?? null,
          location: null,
          startDate: e.startDate ?? null,
          endDate: e.endDate ?? null,
          responsibilities: e.responsibilities ?? [],
        })),
        education: (l.education ?? []).map((e) => ({
          degree: e.degree ?? null,
          institution: e.institution ?? null,
          field: null,
          startDate: null,
          endDate: e.endDate ?? null,
          gpa: null,
          description: null,
        })),
        skills: l.skills ?? [],
        languages: (l.languages ?? []).map((x) => ({ name: x.name, proficiency: x.proficiency ?? null })),
        // Sections the degraded path does not ask for. Empty is honest: the
        // moderator adds them, and nothing is invented to fill a gap.
        projects: [], certifications: [], awards: [], courses: [],
        volunteer: [], publications: [], references: [], interests: [],
        personalInfo: {
          nationality: null, dateOfBirth: null, dateOfBirthCalendar: 'unknown',
          maritalStatus: null, residence: l.location ?? null, visaStatus: null,
        },
        confidence: l.confidence ?? 0.6,
        unmappedSections: [],
      });
    },
    // The Handlebars template above cannot be reused off-Genkit, so the replay
    // carries the same RULES as plain text. They are deliberately the short
    // form: a fallback that reproduces the full prompt would drift from it
    // silently, and the rules below are the ones that decide correctness.
    system:
      'You are a CV parsing specialist. You return ONLY a JSON object matching the requested schema — no preamble, no markdown fences. '
      + 'NEVER invent information: absent fields are null or []. Preserve each value in its original language and do not translate proper nouns. '
      + 'Dates keep the client\'s wording but ALWAYS use Latin digits (٢٠١٧ → 2017). '
      + 'One line can be a whole job («محاسب خزينه من ٢٠١٧ إلى ٢٠١٩» → jobTitle + startDate + endDate, company null — never invent an employer). '
      + 'Our own team\'s messages, prices and questions are not CV content. Placeholders like «في الصور» or «[عدد السنوات]» are notes, not data. '
      + 'A stated total («خبرة ٩ سنين») is not a job. Order experiences newest first and set confidence honestly (0 if this is not a career document).',
    user:
      `Heading language: ${i.language}\n`
      + (i.targetJobTitle ? `Target job title: ${i.targetJobTitle}\n` : '')
      + `\nRaw text:\n"""\n${i.rawText}\n"""\n\n`
      // Deliberately asks for the REDUCED shape only — matching
      // LenientStructureSchema. Requesting the full 19-field object is what
      // made this path fail twice on decoration nothing reads.
      + 'Return JSON with EXACTLY these keys and nothing else: '
      + 'fullName, jobTitle, summary, email, phone, location, linkedin, '
      + 'experiences[{jobTitle, company, startDate, endDate, responsibilities[]}], '
      + 'education[{degree, institution, endDate}], '
      + 'skills[] (array of plain strings), '
      + 'languages[{name, proficiency}], '
      + 'confidence (0-1). '
      + 'Use null for unknown strings and [] for unknown arrays. Do NOT add any other key.',
  });
}
