'use server';

/**
 * cveeez 2.0 — conversational CV editor ("اكتب اللي عايزه").
 *
 * Reads the current CV + a natural-language instruction and returns a LIST OF
 * TARGETED OPERATIONS (delete experience X, add experience Y, tweak the
 * summary, …) — never a rewritten CV. The client reviews each op in plain
 * language and applies the accepted ones to the editor store as one undoable
 * step. See lib/cv-v2/ai/command-ops.ts for the operation contract.
 *
 * Prompt-output shape note: the model emits a FLAT op object (every field
 * optional, discriminated only by the `op` string). Flat schemas round-trip
 * through Gemini's JSON mode far more reliably than a strict discriminated
 * union (which becomes a brittle `anyOf`). We then validate each flat op
 * against the strict `CommandOpSchema` and DROP anything that doesn't parse —
 * so a malformed op can never reach the store.
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';
import { runStructuredPrompt } from '@/ai/gateway';
import {
  CommandOpSchema,
  MAX_COMMAND_OPS,
  sanitizeFlatOp,
  sliceCommandEditInput,
  type CommandEditOutput,
  type CommandOp,
} from '@/lib/cv-v2/ai/command-ops';

// ===== Public input contract (mirrored client-side in ai/client.ts) =====

export interface CommandEditInput {
  /** UI language — drives which side of `reply` leads and light phrasing. */
  uiLanguage: 'ar' | 'en';
  /** The user's free-text instruction. */
  instruction: string;
  fullNameEn: string;
  fullNameAr: string;
  jobTitleEn: string;
  jobTitleAr: string;
  summaryEn: string;
  summaryAr: string;
  /** Contact snapshot — lets the model target "غيّر رقم تليفوني" edits. */
  contactEmail?: string;
  contactPhone?: string;
  contactLinkedin?: string;
  contactWebsite?: string;
  contactLocationEn?: string;
  contactLocationAr?: string;
  experiences: Array<{
    id: string;
    jobTitleEn: string;
    jobTitleAr: string;
    companyEn: string;
    companyAr: string;
    startDate?: string;
    endDate?: string;
    isCurrent?: boolean;
    responsibilities: Array<{ en: string; ar: string }>;
  }>;
  skills: Array<{ id: string; nameEn: string; nameAr: string }>;
  education: Array<{
    id: string;
    degreeEn: string;
    degreeAr: string;
    institutionEn: string;
    institutionAr: string;
    fieldOfStudyEn?: string;
    fieldOfStudyAr?: string;
    startDate?: string;
    endDate?: string;
    gpa?: string;
  }>;
  languages: Array<{ id: string; nameEn: string; nameAr: string }>;
  /**
   * Extended sections — OPTIONAL so existing callers keep working. When
   * present they're rendered into the snapshot so the model can target
   * remove_certification / remove_project / … by exact id, and echo existing
   * interests it keeps on a set_interests.
   */
  certifications?: Array<{ id: string; nameEn: string; nameAr: string }>;
  projects?: Array<{ id: string; nameEn: string; nameAr: string }>;
  courses?: Array<{ id: string; nameEn: string; nameAr: string }>;
  awards?: Array<{ id: string; nameEn: string; nameAr: string }>;
  volunteer?: Array<{ id: string; roleEn: string; roleAr: string }>;
  interests?: Array<{ en: string; ar: string }>;
  /**
   * Prior conversation turns (oldest first) for multi-turn clarification. When
   * the model asks a follow-up question and the user replies, the whole
   * exchange is sent back so the next answer stays in context.
   */
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
}

// ===== Prompt I/O schemas (genkit z) =====

const PromptTextPair = z.object({ en: z.string().default(''), ar: z.string().default('') });

const FlatOpSchema = z.object({
  op: z.enum([
    'update_summary',
    'update_job_title',
    'update_full_name',
    'update_contact',
    'add_experience',
    'remove_experience',
    'update_experience',
    'add_responsibility',
    'remove_responsibility',
    'replace_responsibility',
    'add_skill',
    'remove_skill',
    'update_skill',
    'add_education',
    'remove_education',
    'update_education',
    'add_language',
    'remove_language',
    'update_language',
    'add_certification',
    'remove_certification',
    'add_project',
    'remove_project',
    'add_course',
    'remove_course',
    'add_award',
    'remove_award',
    'add_volunteer',
    'remove_volunteer',
    'set_interests',
  ]),
  // Targeting (echo EXACT ids from the snapshot).
  targetId: z.string().optional(),
  experienceId: z.string().optional(),
  index: z.number().optional(),
  // Payloads (only the ones relevant to `op` are read; others ignored).
  text: PromptTextPair.optional(),
  jobTitle: PromptTextPair.optional(),
  company: PromptTextPair.optional(),
  name: PromptTextPair.optional(),
  degree: PromptTextPair.optional(),
  institution: PromptTextPair.optional(),
  fieldOfStudy: PromptTextPair.optional(),
  proficiency: PromptTextPair.optional(),
  responsibilities: z.array(PromptTextPair).optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  gpa: z.string().optional(),
  isCurrent: z.boolean().optional(),
  level: z.enum(['beginner', 'intermediate', 'advanced', 'expert', 'none']).optional(),
  // update_contact payloads.
  email: z.string().optional(),
  phone: z.string().optional(),
  linkedin: z.string().optional(),
  website: z.string().optional(),
  location: PromptTextPair.optional(),
  // Extended-section payloads.
  issuer: PromptTextPair.optional(),
  provider: PromptTextPair.optional(),
  organization: PromptTextPair.optional(),
  role: PromptTextPair.optional(),
  description: PromptTextPair.optional(),
  date: z.string().optional(),
  url: z.string().optional(),
  technologies: z.array(z.string()).optional(),
  interests: z.array(PromptTextPair).optional(),
});

const PromptInputSchema = z.object({
  uiLanguage: z.string(),
  instruction: z.string(),
  fullNameEn: z.string(),
  fullNameAr: z.string(),
  jobTitleEn: z.string(),
  jobTitleAr: z.string(),
  summaryEn: z.string(),
  summaryAr: z.string(),
  contactLine: z.string().default(''),
  experiences: z.array(
    z.object({
      id: z.string(),
      jobTitleEn: z.string(),
      jobTitleAr: z.string(),
      companyEn: z.string(),
      companyAr: z.string(),
      dates: z.string(),
      responsibilities: z.array(z.object({ i: z.number(), en: z.string(), ar: z.string() })),
    }),
  ),
  skills: z.array(z.object({ id: z.string(), nameEn: z.string(), nameAr: z.string() })),
  education: z.array(
    z.object({
      id: z.string(),
      degreeEn: z.string(),
      degreeAr: z.string(),
      institutionEn: z.string(),
      institutionAr: z.string(),
      meta: z.string(),
    }),
  ),
  languages: z.array(z.object({ id: z.string(), nameEn: z.string(), nameAr: z.string() })),
  certifications: z
    .array(z.object({ id: z.string(), nameEn: z.string(), nameAr: z.string() }))
    .default([]),
  projects: z
    .array(z.object({ id: z.string(), nameEn: z.string(), nameAr: z.string() }))
    .default([]),
  courses: z
    .array(z.object({ id: z.string(), nameEn: z.string(), nameAr: z.string() }))
    .default([]),
  awards: z
    .array(z.object({ id: z.string(), nameEn: z.string(), nameAr: z.string() }))
    .default([]),
  volunteer: z
    .array(z.object({ id: z.string(), roleEn: z.string(), roleAr: z.string() }))
    .default([]),
  interestsLine: z.string().default(''),
  historyBlock: z.string().default(''),
});

const PromptOutputSchema = z.object({
  reply: PromptTextPair,
  operations: z.array(FlatOpSchema).default([]),
});

const commandPrompt = ai.definePrompt({
  name: 'cvV2CommandEdit',
  // NO pinned model. The rotation supplies one per attempt from this flow's
  // ladder; pinning here overrode it and nailed every call to gemini-2.5-flash,
  // which production's keys answer 404 on: 'no longer available to new users …
  // use models/gemini-3.6-flash'.
  input: { schema: PromptInputSchema },
  output: { schema: PromptOutputSchema },
  prompt: `You are the editing engine of a bilingual (English + Arabic) CV builder. The user gives you an instruction in their own words; you translate it into a precise list of EDIT OPERATIONS on their existing CV. You NEVER rewrite the whole CV and you NEVER invent facts.

{{#if historyBlock}}CONVERSATION SO FAR (oldest first; the USER INSTRUCTION below is the user's LATEST reply — use this back-and-forth to resolve which item they mean and what text to use):
{{{historyBlock}}}

{{/if}}USER INSTRUCTION
"""{{{instruction}}}"""
(UI language: {{uiLanguage}})

CURRENT CV SNAPSHOT — use the EXACT ids below when targeting an item.

NAME: {{{fullNameEn}}} / {{{fullNameAr}}}
TITLE: {{{jobTitleEn}}} / {{{jobTitleAr}}}
{{#if contactLine}}CONTACT: {{{contactLine}}}
{{/if}}SUMMARY:
  EN: {{{summaryEn}}}
  AR: {{{summaryAr}}}

EXPERIENCES:
{{#each experiences}}
- id={{id}} | {{jobTitleEn}} / {{jobTitleAr}}{{#if companyEn}} @ {{companyEn}} / {{companyAr}}{{/if}}{{#if dates}} ({{dates}}){{/if}}
  responsibilities:
  {{#each responsibilities}}    [{{i}}] {{en}} / {{ar}}
  {{/each}}
{{/each}}

SKILLS:
{{#each skills}}- id={{id}} | {{nameEn}} / {{nameAr}}
{{/each}}

EDUCATION:
{{#each education}}- id={{id}} | {{degreeEn}} / {{degreeAr}}{{#if institutionEn}} @ {{institutionEn}} / {{institutionAr}}{{/if}}{{#if meta}} ({{meta}}){{/if}}
{{/each}}

LANGUAGES:
{{#each languages}}- id={{id}} | {{nameEn}} / {{nameAr}}
{{/each}}
{{#if certifications}}
CERTIFICATIONS:
{{#each certifications}}- id={{id}} | {{nameEn}} / {{nameAr}}
{{/each}}
{{/if}}{{#if projects}}
PROJECTS:
{{#each projects}}- id={{id}} | {{nameEn}} / {{nameAr}}
{{/each}}
{{/if}}{{#if courses}}
COURSES:
{{#each courses}}- id={{id}} | {{nameEn}} / {{nameAr}}
{{/each}}
{{/if}}{{#if awards}}
AWARDS:
{{#each awards}}- id={{id}} | {{nameEn}} / {{nameAr}}
{{/each}}
{{/if}}{{#if volunteer}}
VOLUNTEER:
{{#each volunteer}}- id={{id}} | {{roleEn}} / {{roleAr}}
{{/each}}
{{/if}}{{#if interestsLine}}
INTERESTS: {{{interestsLine}}}
{{/if}}

AVAILABLE OPERATIONS (emit an "operations" array; each item = one object with an "op" field + only the fields that op needs):
- update_summary        { text:{en,ar} }   ← the new summary goes in "text"
- update_job_title       { text:{en,ar} }   ← the new title goes in "text" (NOT "jobTitle")
- update_full_name       { text:{en,ar} }   ← the corrected/new full name goes in "text"
- update_contact         { email?, phone?, linkedin?, website?, location:{en,ar}? } ← include ONLY the fields the user asked to change, verbatim from their words (email/phone/links are plain strings, NOT bilingual)
- add_experience         { jobTitle:{en,ar}, company:{en,ar}?, startDate?, endDate?, isCurrent?, responsibilities:[{en,ar}]? }
- remove_experience      { targetId }            ← an experience id from the snapshot
- update_experience      { targetId, jobTitle?, company?, startDate?, endDate?, isCurrent? }
- add_responsibility     { experienceId, text:{en,ar} }
- remove_responsibility  { experienceId, index }  ← the [i] number shown above
- replace_responsibility { experienceId, index, text:{en,ar} }
- add_skill              { name:{en,ar}, level? }  level ∈ beginner|intermediate|advanced|expert|none
- remove_skill           { targetId }             ← a skill id
- update_skill           { targetId, name:{en,ar}?, level? } ← rename a skill and/or change its level
- add_education          { degree:{en,ar}, institution:{en,ar}?, startDate?, endDate?, gpa? }
- remove_education       { targetId }             ← an education id
- update_education       { targetId, degree?, institution?, fieldOfStudy?, startDate?, endDate?, gpa? }
- add_language           { name:{en,ar}, proficiency:{en,ar}? }
- remove_language        { targetId }             ← a language id
- update_language        { targetId, name:{en,ar}?, proficiency:{en,ar}? }
- add_certification      { name:{en,ar}, issuer:{en,ar}?, date?, url? }
- remove_certification   { targetId }             ← a certification id
- add_project            { name:{en,ar}, description:{en,ar}?, technologies:[string]?, url?, date? }
- remove_project         { targetId }             ← a project id
- add_course             { name:{en,ar}, provider:{en,ar}?, date?, url? }
- remove_course          { targetId }             ← a course id
- add_award              { name:{en,ar}, issuer:{en,ar}?, date?, description:{en,ar}? }
- remove_award           { targetId }             ← an award id
- add_volunteer          { role:{en,ar}, organization:{en,ar}?, startDate?, endDate?, description:{en,ar}? }
- remove_volunteer       { targetId }             ← a volunteer id
- set_interests          { interests:[{en,ar}] }  ← REPLACES the whole interests list. Echo the existing interests you intend to KEEP plus any new ones.

EXAMPLES
- "أضف كورس CS50 من هارفارد 2024" → add_course { name:{en:"CS50",ar:"CS50"}, provider:{en:"Harvard University",ar:"جامعة هارفارد"}, date:"2024" }
- "add my AWS Solutions Architect certification from Amazon, 2023" → add_certification { name:{en:"AWS Solutions Architect",ar:"AWS Solutions Architect"}, issuer:{en:"Amazon",ar:"أمازون"}, date:"2023" }

RULES
1. Output BOTH languages for every text payload — write each natively, never a word-for-word translation. If the user gave content in one language only, write the other side yourself in a natural, equivalent way (this is translation of THEIR words, not fabrication of new facts).
2. NEVER fabricate facts. If the user says "add a job at Google" with no dates/details, add the experience with the title/company they gave and leave startDate/endDate/responsibilities empty. Do NOT invent metrics, dates, or duties. For contact edits (phone/email/links), copy the value EXACTLY as the user typed it — never reformat, complete, or invent digits/handles; if they asked to change a contact field without giving the new value, ask for it in "reply" instead.
3. To DELETE or EDIT an item you MUST use its EXACT id (targetId / experienceId) from the snapshot above. Never guess an id.
4. AMBIGUITY: if the instruction could match more than one item and a wrong pick would delete/overwrite real data (e.g. "delete the experience" when there are several), DO NOT guess. Return an empty operations array and put a short clarifying question in "reply" listing the candidates.
5. UNSUPPORTED: if the request isn't possible with the operations above, return empty operations and explain briefly in "reply".
6. When you DO produce operations, "reply" is a one-sentence confirmation of what you're about to do (e.g. "تمام — هحذف خبرة نون وأضيف خبرة جديدة، راجعها تحت.").
7. Bullet/summary quality when you write text: strong action verbs, no first-person pronouns, keep any real numbers the user provides, no filler ("responsible for", "مسؤول عن").
8. Cap: at most ${MAX_COMMAND_OPS} operations. If the request implies more, do the most important ones and say so in "reply".
9. "reply" must be written primarily in the UI language ({{uiLanguage}}) on that side, with the other side a natural equivalent.
10. TECHNICAL TERMS STAY IN LATIN SCRIPT — in BOTH language sides. Technology/tool/framework/product names, programming languages, and acronyms (React, TypeScript, Node.js, AWS, SQL, Photoshop, CS50, …) MUST be written in Latin letters even on the Arabic side: the ar side of a skill named "React" is "React", NEVER "رياكت"; "Node.js" stays "Node.js", NEVER "نود.جي إس". Never transliterate a technical term into Arabic script. General profession/role words still translate normally ("developer" → "مطوّر", "Project Management" → "إدارة المشاريع").

Return ONLY the JSON object — no preamble, no markdown fences.`,
});

/**
 * Public entrypoint — invoked through the guarded /api/cv-v2/ai route
 * (flow: 'command-edit'). Returns a validated CommandEditOutput; any op the
 * model emits that fails strict validation is dropped (never reaches the store).
 */
export async function cvV2CommandEdit(rawInput: CommandEditInput): Promise<CommandEditOutput> {
  // Shared slicing (also applied by the API route BEFORE its size cap, so a
  // big CV isn't rejected at the door for content this flow would trim anyway).
  const input = sliceCommandEditInput(rawInput);
  // Flatten the prior turns into a compact transcript (last 8 turns, each
  // capped — the caps live in sliceCommandEditInput) so a multi-turn
  // clarification stays in context without bloating the prompt.
  const historyBlock = (input.history ?? [])
    .map((t) => `${t.role === 'user' ? 'USER' : 'ASSISTANT'}: ${t.text}`)
    .join('\n');
  // Compact one-line contact snapshot — only the filled fields, so the model
  // can resolve "غيّر رقمي" against what's actually there.
  const contactLine = [
    input.contactEmail && `email=${input.contactEmail}`,
    input.contactPhone && `phone=${input.contactPhone}`,
    input.contactLinkedin && `linkedin=${input.contactLinkedin}`,
    input.contactWebsite && `website=${input.contactWebsite}`,
    (input.contactLocationEn || input.contactLocationAr) &&
      `location=${input.contactLocationEn || ''} / ${input.contactLocationAr || ''}`,
  ]
    .filter(Boolean)
    .join(' | ');
  const raw = await runStructuredPrompt(
    commandPrompt,
    {
      uiLanguage: input.uiLanguage,
      instruction: input.instruction,
      historyBlock,
      contactLine,
      fullNameEn: input.fullNameEn,
      fullNameAr: input.fullNameAr,
      jobTitleEn: input.jobTitleEn,
      jobTitleAr: input.jobTitleAr,
      summaryEn: input.summaryEn,
      summaryAr: input.summaryAr,
      experiences: input.experiences.map((e) => ({
        id: e.id,
        jobTitleEn: e.jobTitleEn,
        jobTitleAr: e.jobTitleAr,
        companyEn: e.companyEn,
        companyAr: e.companyAr,
        // Surface the current dates so update_experience can target them and so
        // the model doesn't blank a date it can't see. isCurrent → "…→present".
        dates: [e.startDate, e.isCurrent ? 'present' : e.endDate]
          .filter(Boolean)
          .join(' → '),
        responsibilities: e.responsibilities.map((r, i) => ({ i, en: r.en, ar: r.ar })),
      })),
      skills: input.skills.map((s) => ({ id: s.id, nameEn: s.nameEn, nameAr: s.nameAr })),
      education: input.education.map((ed) => ({
        id: ed.id,
        degreeEn: ed.degreeEn,
        degreeAr: ed.degreeAr,
        institutionEn: ed.institutionEn,
        institutionAr: ed.institutionAr,
        // dates + GPA + field of study, so update_education can reference them.
        meta: [
          [ed.startDate, ed.endDate].filter(Boolean).join(' → '),
          ed.gpa ? `GPA ${ed.gpa}` : '',
          ed.fieldOfStudyEn || ed.fieldOfStudyAr
            ? `field: ${ed.fieldOfStudyEn || ''} / ${ed.fieldOfStudyAr || ''}`
            : '',
        ]
          .filter(Boolean)
          .join(', '),
      })),
      languages: input.languages,
      certifications: (input.certifications ?? []).map((c) => ({
        id: c.id,
        nameEn: c.nameEn,
        nameAr: c.nameAr,
      })),
      projects: (input.projects ?? []).map((p) => ({ id: p.id, nameEn: p.nameEn, nameAr: p.nameAr })),
      courses: (input.courses ?? []).map((c) => ({ id: c.id, nameEn: c.nameEn, nameAr: c.nameAr })),
      awards: (input.awards ?? []).map((a) => ({ id: a.id, nameEn: a.nameEn, nameAr: a.nameAr })),
      volunteer: (input.volunteer ?? []).map((v) => ({ id: v.id, roleEn: v.roleEn, roleAr: v.roleAr })),
      interestsLine: (input.interests ?? [])
        .map((i) => [i.en, i.ar].filter(Boolean).join(' / '))
        .filter(Boolean)
        .join(' | '),
    },
    PromptOutputSchema,
    { operation: 'cv-v2-command-edit' },
  );

  // Validate each flat op against the strict union; drop anything invalid so a
  // malformed / hallucinated op can never reach the store. Before validating:
  //   1. coerce a few payload-field aliases the model sometimes swaps (observed
  //      in testing: it put the new title under `jobTitle`/`name` on
  //      update_job_title instead of `text`);
  //   2. truncate over-long bilingual sides (sanitizeFlatOp) so a verbose model
  //      degrades gracefully instead of the op vanishing.
  // When something still gets dropped, we TELL the user (the reply text already
  // promised the edit — silence there was a verified trust bug).
  const operations: CommandOp[] = [];
  let dropped = 0;
  for (const flat of raw.operations ?? []) {
    if (operations.length >= MAX_COMMAND_OPS) break;
    const f: Record<string, unknown> = sanitizeFlatOp({ ...flat });
    if (f.op === 'update_job_title' && !f.text) f.text = f.jobTitle ?? f.name;
    if (f.op === 'update_summary' && !f.text) f.text = f.name ?? f.jobTitle;
    if (f.op === 'update_full_name' && !f.text) f.text = f.name;
    if (f.op === 'add_skill' && !f.name) f.name = f.text;
    if (f.op === 'add_language' && !f.name) f.name = f.text;
    if (f.op === 'update_skill' && !f.name && f.text) f.name = f.text;
    if (f.op === 'update_language' && !f.name && f.text) f.name = f.text;
    const parsed = CommandOpSchema.safeParse(f);
    if (parsed.success) operations.push(parsed.data);
    else dropped += 1;
  }

  let replyEn = raw.reply?.en ?? '';
  let replyAr = raw.reply?.ar ?? '';
  if (dropped > 0) {
    const noticeAr =
      dropped === 1
        ? '⚠️ تعديل واحد سقط لمشكلة تنسيق — جرّب تطلبه تاني بصياغة أبسط.'
        : `⚠️ ${dropped} تعديلات سقطت لمشكلة تنسيق — جرّب تطلبها تاني بصياغة أبسط.`;
    const noticeEn =
      dropped === 1
        ? '⚠️ One edit was dropped due to a formatting issue — try asking for it again in simpler wording.'
        : `⚠️ ${dropped} edits were dropped due to a formatting issue — try asking for them again in simpler wording.`;
    replyAr = replyAr ? `${replyAr}\n${noticeAr}` : noticeAr;
    replyEn = replyEn ? `${replyEn}\n${noticeEn}` : noticeEn;
  }

  return {
    reply: { en: replyEn, ar: replyAr },
    operations,
  };
}
