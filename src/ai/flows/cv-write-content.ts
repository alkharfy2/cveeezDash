'use server';
/**
 * STEP TWO of two: write the CV.
 *
 * Takes the structured roles produced by cv-structure-from-text and writes the
 * parts a human CV writer writes — a professional summary, achievement bullets
 * per role, and categorised skills — in BOTH languages at once.
 *
 * ── The one place this deviates from the site's prompt, and why ────────────
 *
 * The site's enrichment prompt is a strict one-for-one bullet REWRITER:
 *   "Rewrite each bullet ONE-FOR-ONE. Echo its bulletId…"
 *   "DO NOT add bullets that weren't in the input."
 * That is correct for its job — a user pasted a finished CV and wants it
 * improved. It is useless for ours: our roles come from a single WhatsApp line
 * («محاسب خزينه من ٢٠١٧ إلى ٢٠١٩») and have NO bullets to rewrite. Run the site
 * prompt here and it returns nothing at all.
 *
 * So bullets are WRITTEN, not rewritten — and because "write" is exactly where
 * a model starts inventing, every bullet is bound to evidence: the model is
 * given the raw source text and told each bullet must be traceable to it. That
 * instruction is not trusted on its own. verify-no-fabrication.ts checks the
 * output afterwards, and anything unverifiable reaches the moderator flagged
 * and pre-unchecked.
 *
 * Everything else is the site's prompt near-verbatim: the banned-phrase lists
 * in both languages, verb diversity, seniority calibration, industry
 * vocabulary, "technical terms stay Latin in both languages", and the ban on
 * inventing companies, schools, dates or metrics.
 */

import { z, type Genkit } from 'genkit';
import { makeRotatingGeminiOp } from '@/ai/gemini-rotation';
import { runStructuredWithFallback } from '@/lib/cv-v2/ai/structured-fallback';
import { CV_WRITE_MODELS } from '@/lib/cv-v2/ai/models';

const RoleInputSchema = z.object({
  id: z.string(),
  jobTitle: z.string().nullable(),
  company: z.string().nullable(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  /** Whatever the source already said about this role, if anything. */
  existing: z.array(z.string()).default([]),
});

const WriteInputSchema = z.object({
  fullName: z.string(),
  jobTitle: z.string(),
  industry: z.string().optional(),
  yearsOfExperience: z.number().optional(),
  /** The document's language — what the client actually bought. */
  language: z.enum(['en', 'ar', 'bilingual']),
  roles: z.array(RoleInputSchema).max(10),
  existingSkills: z.array(z.string()).max(60).default([]),
  /**
   * The raw harvested text. Present so bullets can be grounded in it, and so
   * the verifier has the same reference the model had.
   */
  sourceText: z.string().max(30_000),
});
export type WriteInput = z.infer<typeof WriteInputSchema>;

const BilingualLine = z.object({
  en: z.string().describe('English text. Empty string only if genuinely impossible.'),
  ar: z.string().describe('Arabic text, written natively — never a literal translation.'),
});

const WriteOutputSchema = z.object({
  summary: BilingualLine.describe('Professional summary, 2-3 sentences per language.'),
  roles: z.array(z.object({
    id: z.string().describe('Echo the role id EXACTLY as given.'),
    jobTitle: BilingualLine.describe('The role title in both languages.'),
    company: BilingualLine.describe('The employer in both languages. Empty strings if the source gave none — NEVER invent one.'),
    bullets: z.array(BilingualLine).max(6).describe('Achievement bullets, each traceable to the source.'),
  })),
  skills: z.array(z.object({
    en: z.string(),
    ar: z.string(),
    reason: z.string().describe('One short English line naming the evidence in the source.'),
  })).max(14),
  /**
   * The model's own account of what it could not support. This is the honest
   * counterpart to "never invent": when a role has no detail, the right output
   * is a question for the client, not an invented achievement.
   */
  needsInput: z.array(z.object({
    field: z.string().describe('Which role or section is thin.'),
    question: z.string().describe('One short question in Egyptian Arabic, ready to send to the client.'),
  })).max(5),
});
export type WriteOutput = z.infer<typeof WriteOutputSchema>;

function definePromptFor(aiInstance: Genkit, idx: number) {
  const prompt = aiInstance.definePrompt({
    name: `cvWriteContent_${idx}`,
    // NO pinned model. The rotation supplies one per attempt from this flow's
    // ladder (CV_*_MODELS); pinning here overrode that and nailed every call to
    // gemini-2.5-flash, which production's keys answer 404 on.
    input: { schema: WriteInputSchema },
    output: { schema: WriteOutputSchema },
    prompt: `You are a senior CV writing expert for the Egyptian and Gulf professional markets. Write this candidate's CV content in ONE pass, producing bilingual (English + Arabic) output for every section.

CANDIDATE
Name:  {{{fullName}}}
Title: {{{jobTitle}}}
{{#if yearsOfExperience}}Years of experience: {{yearsOfExperience}}{{/if}}
{{#if industry}}Industry: {{{industry}}}{{/if}}
Document language: {{{language}}}

ROLES (most recent first — echo each id EXACTLY)
{{#each roles}}
- [{{id}}] {{jobTitle}}{{#if company}} @ {{company}}{{/if}} ({{startDate}} → {{endDate}})
{{#each existing}}    already known: {{{this}}}
{{/each}}
{{/each}}

EXISTING SKILLS (do NOT suggest these again)
{{#each existingSkills}}- {{this}}
{{/each}}

=== SOURCE OF TRUTH — everything the client actually told us ===
{{{sourceText}}}
=== end of source ===

OUTPUT TASKS

1. SUMMARY
   - 2-3 sentences. ~40-60 EN words / ~30-50 AR words.
   - Open with seniority + domain{{#if yearsOfExperience}} and the years of experience{{/if}}; close with the strongest CREDIBLE value.
   - Action-verb forward (Led, Delivered, Built, Scaled / قاد، أنجز، بنى، طوّر).
   - NO first-person pronouns. NO marketing fluff. Don't echo the name.
   - BANNED without evidence: "hardworking", "team player", "passionate", "results-driven", "detail-oriented".

2. BULLETS — 2 to 4 per role
   ⚠️ You are WRITING these, not rewriting. The source is a WhatsApp conversation, so most roles arrive as a bare title and a date range.
   - EVERY bullet must be traceable to the SOURCE OF TRUTH above, or to what the role itself unambiguously entails. If the source says nothing about a role beyond its title, write 1-2 bullets describing the STANDARD, verifiable scope of that exact title in that industry — and never state an outcome, a number, a system name or a client name that is not in the source.
   - Form: [strong verb] + [what was done] + [scope or outcome].
     ❌ "Responsible for accounts payable"  ✅ "Managed the full purchase-to-pay cycle for vendor and provider invoices"
   - 12-25 EN words / 8-20 AR words.
   - VERB DIVERSITY: within one role, never start two bullets with the same verb. Vary across Led, Built, Delivered, Reduced, Managed, Owned, Prepared, Reconciled, Streamlined, Automated, Negotiated, Oversaw / قاد، بنى، طوّر، حسّن، أدار، نفّذ، أعدّ، راجع، تابع.
   - BANNED phrases — never use:
     EN: "Responsible for", "Assisted with", "Helped with", "Worked on", "Tasks included", "Duties involved", "In charge of"
     AR: "مسؤول عن", "ساعدت في", "ساهمت في", "عملت على", "كان من ضمن مهامي"
   - NO weak qualifiers: "successfully", "effectively", "various", "many", "several".
   - 🚫 METRICS: if the source states a number, KEEP it exactly. If it does not, express impact QUALITATIVELY. Inventing a percentage, a headcount, a budget or a timeframe is the single worst thing you can do here — it will be caught and it destroys the client's trust.
   - No first-person pronouns.

3. SKILLS — 5 to 12
   - Only skills EVIDENCED by the roles or the source. One short English line under \`reason\` naming that evidence.
   - Output both languages. TECHNICAL TERMS STAY LATIN IN BOTH (Arabic side keeps "QuickBooks", never "كويك بوكس"). General profession words translate normally.
   - Do not repeat anything in EXISTING SKILLS (case-insensitive).

4. NEEDS INPUT — up to 5
   - For any role or section too thin to write well, one SHORT question in Egyptian Arabic that the client can answer from their phone in a line.
   - Ask for the things that most improve a CV: numbers (team size, invoice volume, budget), employer names that are missing, and exact dates.
   - Friendly and plain — no internal jargon, no prices.

GLOBAL RULES
- Bilingual: write each language natively. Never word-for-word translate.
- Never fabricate companies, schools, dates or metrics. An empty company stays empty.
- Correct tenses: past for finished roles, present for the current one.
- SENIORITY CALIBRATION: match the register to the years and the roles — 0-2 yrs: execution and learning velocity (never inflate scope); 3-6: ownership and end-to-end delivery; 7-12: leadership, cross-team scope, mentoring, business impact; 13+: strategy, budget scale, org building.
- INDUSTRY VOCABULARY: mirror the candidate's own field (finance → compliance, reconciliation, closing; tech → scalability, architecture; healthcare → patient outcomes; sales → pipeline, retention). Pull the domain words from the SOURCE — never bolt on unsupported buzzwords.
- ATS-friendly phrasing throughout.

Return ONLY the JSON object — no preamble, no markdown fences.`,
  });

  return async (input: WriteInput): Promise<WriteOutput> => {
    const { output } = await prompt(input);
    if (!output) throw new Error('cv-write: empty model output');
    return output;
  };
}

const run = makeRotatingGeminiOp<WriteInput, WriteOutput>(
  definePromptFor,
  'cv-write-content',
  // Pro ladder: this call IS the deliverable. See ai/models.ts.
  CV_WRITE_MODELS,
);

/** Returns null on failure — a failed write degrades to "write it by hand". */
export async function writeCvContent(
  input: WriteInput,
  /** Ceiling on the key rotation — see the note in cv-structure-from-text. */
  opts?: { primaryBudgetMs?: number },
): Promise<WriteOutput | null> {
  const parsed = WriteInputSchema.safeParse(input);
  if (!parsed.success) {
    console.error('[cv-write] bad input', parsed.error.flatten());
    return null;
  }
  const i = parsed.data;

  const rolesBlock = i.roles
    .map((r) => `- [${r.id}] ${r.jobTitle ?? '?'}${r.company ? ` @ ${r.company}` : ''} (${r.startDate ?? '?'} → ${r.endDate ?? '?'})`
      + (r.existing.length ? `\n${r.existing.map((x) => `    already known: ${x}`).join('\n')}` : ''))
    .join('\n');

  /**
   * The fallback provider gets a SHORTER source than Gemini does.
   *
   * Groq's free tier is bounded by tokens-per-minute, not just requests, and
   * the write call follows the structure call immediately — so the pair
   * together exceeded the window and Groq returned nothing at all, twice.
   * Gemini has a million-token context and no such problem, so only the
   * degraded path is trimmed.
   *
   * Trimmed from the FRONT: the end of a conversation carries the corrections
   * and the final state of every answer, while the opening is greetings and
   * pricing. Cutting the tail would preferentially discard the truth.
   */
  const fallbackSource = i.sourceText.length > 4_000 ? i.sourceText.slice(-4_000) : i.sourceText;

  return runStructuredWithFallback<WriteOutput>({
    label: 'cv-write',
    primaryBudgetMs: opts?.primaryBudgetMs,
    primary: () => run(i),
    schema: WriteOutputSchema,
    // A full bilingual CV is large, but 8K invited a truncated (and therefore
    // invalid) JSON body on a TPM-limited key.
    maxTokens: 5_000,
    system:
      'You are a senior CV writing expert for the Egyptian and Gulf markets. Return ONLY a JSON object matching the requested schema — no preamble, no fences. '
      + 'Write BOTH English and Arabic natively for every field; never word-for-word translate. Technical terms stay Latin in BOTH languages. '
      + 'NEVER fabricate companies, schools, dates or metrics: if the source states a number, keep it exactly; if it does not, express impact qualitatively. '
      + 'Bullets are achievements, not duties: [strong verb] + [what was done] + [scope or outcome]. '
      + 'BANNED: "Responsible for", "Assisted with", "Helped with", "Worked on", "Tasks included", "In charge of", "مسؤول عن", "ساعدت في", "ساهمت في", "عملت على"; '
      + 'and the unevidenced clichés "hardworking", "team player", "passionate", "results-driven". '
      + 'Never start two bullets in the same role with the same verb. No first-person pronouns. Past tense for finished roles, present for the current one.',
    user:
      `Candidate: ${i.fullName}\nTitle: ${i.jobTitle}\n`
      + (i.yearsOfExperience ? `Years: ${i.yearsOfExperience}\n` : '')
      + (i.industry ? `Industry: ${i.industry}\n` : '')
      + `Document language: ${i.language}\n\n`
      + `ROLES (echo each id EXACTLY):\n${rolesBlock}\n\n`
      + `EXISTING SKILLS (do not repeat): ${i.existingSkills.join(', ') || '(none)'}\n\n`
      + `=== SOURCE OF TRUTH ===\n${fallbackSource}\n=== end ===\n\n`
      + 'Return JSON: { summary:{en,ar}, roles:[{id, jobTitle:{en,ar}, company:{en,ar}, bullets:[{en,ar}]}], '
      + 'skills:[{en,ar,reason}], needsInput:[{field,question}] }. '
      + '2-4 bullets per role, each traceable to the SOURCE. company is {"en":"","ar":""} when the source names no employer. '
      + 'skills: 5-12 evidenced entries. needsInput: up to 5 SHORT questions in Egyptian Arabic for whatever is too thin to write well.',
  });
}
