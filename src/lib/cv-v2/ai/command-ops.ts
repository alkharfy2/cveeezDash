/**
 * Shared contract for the conversational CV editor ("اكتب اللي عايزه").
 *
 * The command-edit AI flow reads the current CV + a natural-language
 * instruction and returns a validated LIST OF OPERATIONS — never a rewritten
 * CV. The client shows each op in plain language, lets the user accept/reject,
 * and applies the accepted ones to the editor store as ONE undoable step.
 *
 * Lives outside the `'use server'` flow module (like enrich-plan.ts) so both
 * the client panel and the store can import the types + the describe helper
 * without pulling server code into the bundle.
 *
 * Design guarantees:
 *   - Every mutation is explicit and targeted (by id / index) — nothing else
 *     in the CV is touched.
 *   - The model NEVER fabricates: unknown fields are left blank, and an
 *     ambiguous/undoable request comes back as a `reply` question with no
 *     destructive op guessed.
 *   - Text payloads are bilingual (en + ar) like the rest of the schema.
 */

import { z } from 'zod';
import type { Profile } from '../schema/profile';

/**
 * Per-side character ceiling for bilingual payloads. Raised from 600 → 1200:
 * summary-bearing ops (update_summary, long bullets) legitimately exceed 600,
 * and a hard reject silently DROPPED the op after the model's reply text had
 * already promised it. The flow truncates model output to this ceiling (with
 * an ellipsis) BEFORE validation — see `sanitizeFlatOp` — so an over-long side
 * degrades gracefully instead of vanishing.
 */
export const TEXT_PAIR_MAX_CHARS = 1200;

/** A bilingual text payload. Either side may be '' (the store fills the other
 *  side from context / leaves blank — never fabricated by us). */
const TextPair = z.object({
  en: z.string().max(TEXT_PAIR_MAX_CHARS).default(''),
  ar: z.string().max(TEXT_PAIR_MAX_CHARS).default(''),
});

const Level = z.enum(['beginner', 'intermediate', 'advanced', 'expert', 'none']);

/**
 * The operation union. Each variant is intentionally small and maps 1:1 to a
 * store mutation. `targetId` / `experienceId` MUST be an id echoed from the
 * snapshot the model was given; the store skips any op whose target no longer
 * exists (defensive — never throws, never mutates the wrong item).
 */
export const CommandOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('update_summary'), text: TextPair }),
  z.object({ op: z.literal('update_job_title'), text: TextPair }),
  z.object({ op: z.literal('update_full_name'), text: TextPair }),
  // Contact patch — only the provided fields change; everything else stays.
  // Strings are trimmed by the store; location is bilingual like the schema.
  z.object({
    op: z.literal('update_contact'),
    email: z.string().max(120).optional(),
    phone: z.string().max(40).optional(),
    linkedin: z.string().max(200).optional(),
    website: z.string().max(200).optional(),
    location: TextPair.optional(),
  }),

  z.object({
    op: z.literal('add_experience'),
    jobTitle: TextPair,
    company: TextPair.optional(),
    startDate: z.string().max(20).default(''),
    endDate: z.string().max(20).default(''),
    isCurrent: z.boolean().default(false),
    responsibilities: z.array(TextPair).max(12).default([]),
  }),
  z.object({ op: z.literal('remove_experience'), targetId: z.string() }),
  z.object({
    op: z.literal('update_experience'),
    targetId: z.string(),
    jobTitle: TextPair.optional(),
    company: TextPair.optional(),
    startDate: z.string().max(20).optional(),
    endDate: z.string().max(20).optional(),
    isCurrent: z.boolean().optional(),
  }),

  z.object({ op: z.literal('add_responsibility'), experienceId: z.string(), text: TextPair }),
  // `prevText` is a CLIENT-side snapshot of the targeted bullet, captured when
  // the ops arrive for review (never produced by the model). Apply-time compares
  // it against the live bullet so an op can't hit the wrong text after the user
  // edited/reordered bullets between "send" and "apply".
  z.object({
    op: z.literal('remove_responsibility'),
    experienceId: z.string(),
    index: z.number().int().min(0),
    prevText: z.object({ en: z.string(), ar: z.string() }).optional(),
  }),
  z.object({
    op: z.literal('replace_responsibility'),
    experienceId: z.string(),
    index: z.number().int().min(0),
    text: TextPair,
    prevText: z.object({ en: z.string(), ar: z.string() }).optional(),
  }),

  z.object({ op: z.literal('add_skill'), name: TextPair, level: Level.default('none') }),
  z.object({ op: z.literal('remove_skill'), targetId: z.string() }),
  z.object({
    op: z.literal('update_skill'),
    targetId: z.string(),
    name: TextPair.optional(),
    level: Level.optional(),
  }),

  z.object({
    op: z.literal('add_education'),
    degree: TextPair,
    institution: TextPair.optional(),
    startDate: z.string().max(20).default(''),
    endDate: z.string().max(20).default(''),
    gpa: z.string().max(20).default(''),
  }),
  z.object({ op: z.literal('remove_education'), targetId: z.string() }),
  z.object({
    op: z.literal('update_education'),
    targetId: z.string(),
    degree: TextPair.optional(),
    institution: TextPair.optional(),
    fieldOfStudy: TextPair.optional(),
    startDate: z.string().max(20).optional(),
    endDate: z.string().max(20).optional(),
    gpa: z.string().max(20).optional(),
  }),

  z.object({
    op: z.literal('add_language'),
    name: TextPair,
    proficiency: TextPair.optional(),
  }),
  z.object({ op: z.literal('remove_language'), targetId: z.string() }),
  z.object({
    op: z.literal('update_language'),
    targetId: z.string(),
    name: TextPair.optional(),
    proficiency: TextPair.optional(),
  }),

  // ── Extended vocabulary — certifications / projects / courses / awards /
  //    volunteer / interests. Field shapes mirror schema/profile.ts exactly:
  //    bilingual text = TextPair, urls/dates = plain strings. Applied via the
  //    pure `applyExtendedOps` helper below (the store delegates to it).
  z.object({
    op: z.literal('add_certification'),
    name: TextPair,
    issuer: TextPair.optional(),
    date: z.string().max(20).default(''),
    url: z.string().max(300).default(''),
  }),
  z.object({ op: z.literal('remove_certification'), targetId: z.string() }),

  z.object({
    op: z.literal('add_project'),
    name: TextPair,
    description: TextPair.optional(),
    technologies: z.array(z.string().max(60)).max(20).default([]),
    url: z.string().max(300).default(''),
    date: z.string().max(20).default(''),
  }),
  z.object({ op: z.literal('remove_project'), targetId: z.string() }),

  z.object({
    op: z.literal('add_course'),
    name: TextPair,
    provider: TextPair.optional(),
    date: z.string().max(20).default(''),
    url: z.string().max(300).default(''),
  }),
  z.object({ op: z.literal('remove_course'), targetId: z.string() }),

  z.object({
    op: z.literal('add_award'),
    name: TextPair,
    issuer: TextPair.optional(),
    date: z.string().max(20).default(''),
    description: TextPair.optional(),
  }),
  z.object({ op: z.literal('remove_award'), targetId: z.string() }),

  z.object({
    op: z.literal('add_volunteer'),
    role: TextPair,
    organization: TextPair.optional(),
    startDate: z.string().max(20).default(''),
    endDate: z.string().max(20).default(''),
    description: TextPair.optional(),
  }),
  z.object({ op: z.literal('remove_volunteer'), targetId: z.string() }),

  // Replaces the WHOLE interests list — the model is instructed to echo the
  // existing interests it intends to keep plus the new ones.
  z.object({
    op: z.literal('set_interests'),
    interests: z.array(TextPair).max(20).default([]),
  }),
]);
export type CommandOp = z.infer<typeof CommandOpSchema>;
export type CommandOpType = CommandOp['op'];

/** Hard cap so one prompt can't queue an unbounded batch of mutations. */
export const MAX_COMMAND_OPS = 20;

export const CommandEditOutputSchema = z.object({
  /** Short bilingual acknowledgement OR a clarifying question when the request
   *  is ambiguous / can't be done. Always present. */
  reply: TextPair,
  operations: z.array(CommandOpSchema).max(MAX_COMMAND_OPS).default([]),
});
export type CommandEditOutput = z.infer<typeof CommandEditOutputSchema>;

/** True for ops that DELETE data — the review UI flags these in red so a user
 *  can't apply a destructive change without noticing it. */
export function isDestructiveOp(op: CommandOp): boolean {
  return (
    op.op === 'remove_experience' ||
    op.op === 'remove_responsibility' ||
    op.op === 'remove_skill' ||
    op.op === 'remove_education' ||
    op.op === 'remove_language' ||
    op.op === 'remove_certification' ||
    op.op === 'remove_project' ||
    op.op === 'remove_course' ||
    op.op === 'remove_award' ||
    op.op === 'remove_volunteer' ||
    // set_interests REPLACES the whole list — existing interests not echoed
    // back are lost, so it deserves the red review flag.
    op.op === 'set_interests'
  );
}

/** Pick the language side with a fallback to the other, then a placeholder. */
function pick(t: { en: string; ar: string } | undefined, lang: 'ar' | 'en', fallback: string): string {
  if (!t) return fallback;
  return (lang === 'ar' ? t.ar || t.en : t.en || t.ar) || fallback;
}

/**
 * Minimal shape of the profile the describe helper needs to resolve target
 * ids to human labels. Kept structural so the panel can pass the live store
 * profile without a type gymnastics import cycle.
 */
export interface DescribeProfile {
  experiences: Array<{ id: string; jobTitle: { en: string; ar: string }; company: { en: string; ar: string } }>;
  skills: Array<{ id: string; name: { en: string; ar: string } }>;
  education: Array<{ id: string; degree: { en: string; ar: string }; institution: { en: string; ar: string } }>;
  languages: Array<{ id: string; name: { en: string; ar: string } }>;
  // Extended sections — OPTIONAL so existing panel call sites keep compiling;
  // the live store Profile satisfies them structurally when passed whole.
  certifications?: Array<{ id: string; name: { en: string; ar: string } }>;
  projects?: Array<{ id: string; name: { en: string; ar: string } }>;
  courses?: Array<{ id: string; name: { en: string; ar: string } }>;
  awards?: Array<{ id: string; name: { en: string; ar: string } }>;
  volunteer?: Array<{ id: string; role: { en: string; ar: string } }>;
}

/**
 * Deterministic, always-accurate plain-language description of an op for the
 * review list — computed on the CLIENT from the op + the live profile (so it
 * can never drift from what will actually happen, unlike a model-written
 * label). Bilingual.
 */
export function describeOp(op: CommandOp, profile: DescribeProfile, lang: 'ar' | 'en'): string {
  const ar = lang === 'ar';
  const expLabel = (id: string) => {
    const e = profile.experiences.find((x) => x.id === id);
    if (!e) return ar ? '(خبرة غير موجودة)' : '(missing experience)';
    const title = pick(e.jobTitle, lang, ar ? 'خبرة' : 'experience');
    const co = pick(e.company, lang, '');
    return co ? `${title} — ${co}` : title;
  };

  switch (op.op) {
    case 'update_summary':
      return ar ? 'تحديث الملخص المهني' : 'Update the professional summary';
    case 'update_job_title':
      return ar
        ? `تغيير المسمى الوظيفي إلى «${pick(op.text, lang, '')}»`
        : `Change job title to “${pick(op.text, lang, '')}”`;
    case 'update_full_name':
      return ar
        ? `تغيير الاسم إلى «${pick(op.text, lang, '')}»`
        : `Change full name to “${pick(op.text, lang, '')}”`;
    case 'update_contact': {
      const parts: string[] = [];
      if (op.email !== undefined) parts.push(ar ? `البريد: ${op.email}` : `email: ${op.email}`);
      if (op.phone !== undefined) parts.push(ar ? `الهاتف: ${op.phone}` : `phone: ${op.phone}`);
      if (op.linkedin !== undefined) parts.push('LinkedIn');
      if (op.website !== undefined) parts.push(ar ? 'الموقع الإلكتروني' : 'website');
      if (op.location) parts.push(ar ? `الموقع: ${pick(op.location, lang, '')}` : `location: ${pick(op.location, lang, '')}`);
      const what = parts.join(ar ? '، ' : ', ');
      return what
        ? ar ? `تحديث بيانات التواصل (${what})` : `Update contact info (${what})`
        : ar ? 'تحديث بيانات التواصل' : 'Update contact info';
    }
    case 'add_experience':
      return ar
        ? `إضافة خبرة: ${pick(op.jobTitle, lang, 'خبرة جديدة')}${op.company ? ` — ${pick(op.company, lang, '')}` : ''}`
        : `Add experience: ${pick(op.jobTitle, lang, 'new role')}${op.company ? ` — ${pick(op.company, lang, '')}` : ''}`;
    case 'remove_experience':
      return ar ? `حذف خبرة: ${expLabel(op.targetId)}` : `Delete experience: ${expLabel(op.targetId)}`;
    case 'update_experience':
      return ar ? `تعديل خبرة: ${expLabel(op.targetId)}` : `Edit experience: ${expLabel(op.targetId)}`;
    case 'add_responsibility':
      return ar
        ? `إضافة مهمة لـ «${expLabel(op.experienceId)}»: ${pick(op.text, lang, '')}`
        : `Add a bullet to “${expLabel(op.experienceId)}”: ${pick(op.text, lang, '')}`;
    case 'remove_responsibility':
      return ar
        ? `حذف المهمة رقم ${op.index + 1} من «${expLabel(op.experienceId)}»`
        : `Remove bullet #${op.index + 1} from “${expLabel(op.experienceId)}”`;
    case 'replace_responsibility':
      return ar
        ? `تعديل المهمة رقم ${op.index + 1} في «${expLabel(op.experienceId)}»`
        : `Edit bullet #${op.index + 1} in “${expLabel(op.experienceId)}”`;
    case 'add_skill':
      return ar ? `إضافة مهارة: ${pick(op.name, lang, '')}` : `Add skill: ${pick(op.name, lang, '')}`;
    case 'remove_skill': {
      const s = profile.skills.find((x) => x.id === op.targetId);
      const n = s ? pick(s.name, lang, '') : ar ? '(مهارة غير موجودة)' : '(missing skill)';
      return ar ? `حذف مهارة: ${n}` : `Delete skill: ${n}`;
    }
    case 'update_skill': {
      const s = profile.skills.find((x) => x.id === op.targetId);
      const cur = s ? pick(s.name, lang, '') : ar ? '(مهارة غير موجودة)' : '(missing skill)';
      const next = op.name ? pick(op.name, lang, '') : '';
      return ar
        ? `تعديل مهارة «${cur}»${next ? ` إلى «${next}»` : ''}${op.level ? ' (المستوى)' : ''}`
        : `Edit skill “${cur}”${next ? ` to “${next}”` : ''}${op.level ? ' (level)' : ''}`;
    }
    case 'add_education':
      return ar
        ? `إضافة مؤهل: ${pick(op.degree, lang, '')}${op.institution ? ` — ${pick(op.institution, lang, '')}` : ''}`
        : `Add education: ${pick(op.degree, lang, '')}${op.institution ? ` — ${pick(op.institution, lang, '')}` : ''}`;
    case 'remove_education': {
      const e = profile.education.find((x) => x.id === op.targetId);
      const n = e ? pick(e.degree, lang, '') : ar ? '(مؤهل غير موجود)' : '(missing education)';
      return ar ? `حذف مؤهل: ${n}` : `Delete education: ${n}`;
    }
    case 'update_education': {
      const e = profile.education.find((x) => x.id === op.targetId);
      const n = e ? pick(e.degree, lang, '') : ar ? '(مؤهل غير موجود)' : '(missing education)';
      return ar ? `تعديل مؤهل: ${n}` : `Edit education: ${n}`;
    }
    case 'add_language':
      return ar ? `إضافة لغة: ${pick(op.name, lang, '')}` : `Add language: ${pick(op.name, lang, '')}`;
    case 'remove_language': {
      const l = profile.languages.find((x) => x.id === op.targetId);
      const n = l ? pick(l.name, lang, '') : ar ? '(لغة غير موجودة)' : '(missing language)';
      return ar ? `حذف لغة: ${n}` : `Delete language: ${n}`;
    }
    case 'update_language': {
      const l = profile.languages.find((x) => x.id === op.targetId);
      const n = l ? pick(l.name, lang, '') : ar ? '(لغة غير موجودة)' : '(missing language)';
      return ar
        ? `تعديل لغة: ${n}${op.proficiency ? ` (المستوى: ${pick(op.proficiency, lang, '')})` : ''}`
        : `Edit language: ${n}${op.proficiency ? ` (proficiency: ${pick(op.proficiency, lang, '')})` : ''}`;
    }

    // ── Extended sections ──
    case 'add_certification':
      return ar
        ? `إضافة شهادة: ${pick(op.name, lang, '')}${op.issuer ? ` — ${pick(op.issuer, lang, '')}` : ''}`
        : `Add certification: ${pick(op.name, lang, '')}${op.issuer ? ` — ${pick(op.issuer, lang, '')}` : ''}`;
    case 'remove_certification': {
      const c = profile.certifications?.find((x) => x.id === op.targetId);
      const n = c ? pick(c.name, lang, '') : ar ? '(شهادة غير موجودة)' : '(missing certification)';
      return ar ? `حذف شهادة: ${n}` : `Delete certification: ${n}`;
    }
    case 'add_project':
      return ar
        ? `إضافة مشروع: ${pick(op.name, lang, '')}`
        : `Add project: ${pick(op.name, lang, '')}`;
    case 'remove_project': {
      const p = profile.projects?.find((x) => x.id === op.targetId);
      const n = p ? pick(p.name, lang, '') : ar ? '(مشروع غير موجود)' : '(missing project)';
      return ar ? `حذف مشروع: ${n}` : `Delete project: ${n}`;
    }
    case 'add_course':
      return ar
        ? `إضافة كورس: ${pick(op.name, lang, '')}${op.provider ? ` — ${pick(op.provider, lang, '')}` : ''}`
        : `Add course: ${pick(op.name, lang, '')}${op.provider ? ` — ${pick(op.provider, lang, '')}` : ''}`;
    case 'remove_course': {
      const c = profile.courses?.find((x) => x.id === op.targetId);
      const n = c ? pick(c.name, lang, '') : ar ? '(كورس غير موجود)' : '(missing course)';
      return ar ? `حذف كورس: ${n}` : `Delete course: ${n}`;
    }
    case 'add_award':
      return ar
        ? `إضافة جائزة: ${pick(op.name, lang, '')}${op.issuer ? ` — ${pick(op.issuer, lang, '')}` : ''}`
        : `Add award: ${pick(op.name, lang, '')}${op.issuer ? ` — ${pick(op.issuer, lang, '')}` : ''}`;
    case 'remove_award': {
      const a = profile.awards?.find((x) => x.id === op.targetId);
      const n = a ? pick(a.name, lang, '') : ar ? '(جائزة غير موجودة)' : '(missing award)';
      return ar ? `حذف جائزة: ${n}` : `Delete award: ${n}`;
    }
    case 'add_volunteer':
      return ar
        ? `إضافة عمل تطوعي: ${pick(op.role, lang, '')}${op.organization ? ` — ${pick(op.organization, lang, '')}` : ''}`
        : `Add volunteer work: ${pick(op.role, lang, '')}${op.organization ? ` — ${pick(op.organization, lang, '')}` : ''}`;
    case 'remove_volunteer': {
      const v = profile.volunteer?.find((x) => x.id === op.targetId);
      const n = v ? pick(v.role, lang, '') : ar ? '(عمل تطوعي غير موجود)' : '(missing volunteer entry)';
      return ar ? `حذف عمل تطوعي: ${n}` : `Delete volunteer work: ${n}`;
    }
    case 'set_interests': {
      const list = op.interests.map((t) => pick(t, lang, '')).filter(Boolean).join(ar ? '، ' : ', ');
      return ar
        ? `تحديد الاهتمامات: ${list || '(قائمة فارغة)'}`
        : `Set interests: ${list || '(empty list)'}`;
    }
  }
}

// ============================================================
// Model-output sanitization (shared with the flow)
// ============================================================

/** Truncate one string side to the TextPair ceiling, ellipsis-terminated. */
function clampSide(v: unknown): unknown {
  if (typeof v !== 'string' || v.length <= TEXT_PAIR_MAX_CHARS) return v;
  return v.slice(0, TEXT_PAIR_MAX_CHARS - 1) + '…';
}

/** Truncate both sides of a bilingual-looking value; pass through anything else. */
function clampPair(v: unknown): unknown {
  if (v == null || typeof v !== 'object' || Array.isArray(v)) return v;
  const o = v as Record<string, unknown>;
  if (!('en' in o) && !('ar' in o)) return v;
  return { ...o, en: clampSide(o.en), ar: clampSide(o.ar) };
}

/**
 * Pre-validation cleanup of a single FLAT op object emitted by the model:
 * any bilingual side longer than TEXT_PAIR_MAX_CHARS is truncated with an
 * ellipsis instead of letting `CommandOpSchema.safeParse` reject (and thus
 * silently drop) an op the reply text already promised. Pure + defensive —
 * unknown fields pass through untouched.
 */
export function sanitizeFlatOp(flat: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...flat };
  for (const key of [
    'text', 'jobTitle', 'company', 'name', 'degree', 'institution', 'fieldOfStudy',
    'proficiency', 'location', 'issuer', 'provider', 'organization', 'role', 'description',
  ]) {
    if (key in out) out[key] = clampPair(out[key]);
  }
  if (Array.isArray(out.responsibilities)) out.responsibilities = out.responsibilities.map(clampPair);
  if (Array.isArray(out.interests)) out.interests = out.interests.map(clampPair);
  return out;
}

// ============================================================
// Server-side input slicing (shared by the flow AND the API route)
// ============================================================

/**
 * The exact caps the command-edit flow applies when building its prompt input.
 * The API route applies the SAME slice BEFORE measuring the request-size cap —
 * previously a big CV was rejected at the door (24KB cap) even though the flow
 * would have sliced it down anyway.
 */
export const COMMAND_EDIT_LIMITS = {
  instructionChars: 2000,
  historyTurns: 8,
  historyCharsPerTurn: 600,
  experiences: 12,
  responsibilitiesPerExperience: 15,
  skills: 60,
  education: 12,
  languages: 20,
  extendedSection: 12, // certifications / projects / courses / awards / volunteer
  interests: 20,
} as const;

/** Structural shape of the fields `sliceCommandEditInput` trims. */
interface CommandEditSliceable {
  instruction: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  experiences: Array<{ responsibilities: Array<{ en: string; ar: string }> } & Record<string, unknown>>;
  skills: unknown[];
  education: unknown[];
  languages: unknown[];
  certifications?: unknown[];
  projects?: unknown[];
  courses?: unknown[];
  awards?: unknown[];
  volunteer?: unknown[];
  interests?: unknown[];
}

const arr = <T,>(v: unknown, cap: number): T[] => (Array.isArray(v) ? (v as T[]).slice(0, cap) : []);

/**
 * Apply the flow's own slicing to a command-edit input BEFORE any size checks.
 * Idempotent — the flow calls it again internally, producing the same result.
 * Defensive against malformed bodies (non-array fields become []).
 */
export function sliceCommandEditInput<T extends CommandEditSliceable>(input: T): T {
  const L = COMMAND_EDIT_LIMITS;
  // Cast at the end: the per-field slices provably preserve element types, but
  // TS can't see that through the generic spread.
  return {
    ...input,
    instruction: typeof input.instruction === 'string' ? input.instruction.slice(0, L.instructionChars) : '',
    history: Array.isArray(input.history)
      ? input.history.slice(-L.historyTurns).map((t) => ({
          role: t?.role === 'assistant' ? ('assistant' as const) : ('user' as const),
          text: typeof t?.text === 'string' ? t.text.slice(0, L.historyCharsPerTurn) : '',
        }))
      : undefined,
    experiences: arr<T['experiences'][number]>(input.experiences, L.experiences).map((e) => ({
      ...e,
      responsibilities: arr<{ en: string; ar: string }>(
        e?.responsibilities,
        L.responsibilitiesPerExperience,
      ),
    })),
    skills: arr(input.skills, L.skills),
    education: arr(input.education, L.education),
    languages: arr(input.languages, L.languages),
    ...(input.certifications !== undefined
      ? { certifications: arr(input.certifications, L.extendedSection) }
      : {}),
    ...(input.projects !== undefined ? { projects: arr(input.projects, L.extendedSection) } : {}),
    ...(input.courses !== undefined ? { courses: arr(input.courses, L.extendedSection) } : {}),
    ...(input.awards !== undefined ? { awards: arr(input.awards, L.extendedSection) } : {}),
    ...(input.volunteer !== undefined ? { volunteer: arr(input.volunteer, L.extendedSection) } : {}),
    ...(input.interests !== undefined ? { interests: arr(input.interests, L.interests) } : {}),
  } as T;
}

// ============================================================
// Extended-op applier (pure — the store delegates its default case here)
// ============================================================

/** The op types `applyExtendedOps` handles; everything else is ignored by it. */
const EXTENDED_OPS: ReadonlySet<CommandOpType> = new Set([
  'add_certification', 'remove_certification',
  'add_project', 'remove_project',
  'add_course', 'remove_course',
  'add_award', 'remove_award',
  'add_volunteer', 'remove_volunteer',
  'set_interests',
]);

const blankPair = () => ({ en: '', ar: '' });
const copyPair = (t: { en: string; ar: string } | undefined) =>
  t ? { en: t.en, ar: t.ar } : blankPair();

/** Same id scheme as the editor store's newId() — time base36 + 4 random chars. */
function mintId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/** Case-insensitive "already exists" check on a bilingual name (EN side first). */
function nameKey(t: { en: string; ar: string }): string {
  return (t.en || t.ar).trim().toLowerCase();
}

/**
 * Stamp responsibility index-ops with a snapshot of the bullet they target,
 * taken from the profile AS THE USER REVIEWS the ops. Ops whose target doesn't
 * exist are left untouched (the store skips missing targets defensively).
 */
export function attachResponsibilitySnapshots(profile: Profile, ops: CommandOp[]): CommandOp[] {
  return ops.map((op) => {
    if (op.op !== 'remove_responsibility' && op.op !== 'replace_responsibility') return op;
    const exp = profile.experiences.find((e) => e.id === op.experienceId);
    const target = exp?.responsibilities[op.index];
    if (!target) return op;
    return { ...op, prevText: { en: target.en ?? '', ar: target.ar ?? '' } };
  });
}

/**
 * Drop responsibility index-ops whose snapshot no longer matches the live
 * bullet (the user edited/reordered/deleted bullets between "send" and
 * "apply") — an index-op applied after drift would hit the WRONG bullet.
 * Ops without a snapshot pass through unchanged (backwards compatible).
 */
export function dropDriftedResponsibilityOps(
  profile: Profile,
  ops: CommandOp[],
): { ops: CommandOp[]; dropped: number } {
  const same = (a: string | undefined, b: string | undefined) =>
    (a ?? '').trim() === (b ?? '').trim();
  let dropped = 0;
  const kept = ops.filter((op) => {
    if (op.op !== 'remove_responsibility' && op.op !== 'replace_responsibility') return true;
    if (!op.prevText) return true;
    const exp = profile.experiences.find((e) => e.id === op.experienceId);
    const live = exp?.responsibilities[op.index];
    if (live && same(live.en, op.prevText.en) && same(live.ar, op.prevText.ar)) return true;
    dropped += 1;
    return false;
  });
  return { ops: kept, dropped };
}

/**
 * Immutably apply the EXTENDED command ops (certifications, projects, courses,
 * awards, volunteer, interests) to a Profile. Ops outside that vocabulary are
 * ignored — the store's own switch handles them. Add-ops dedupe by name
 * (case-insensitive, mirroring the store's add_skill semantics); remove-ops
 * whose target id no longer exists are skipped defensively. Returns the new
 * profile plus how many ops actually changed it.
 */
export function applyExtendedOps(
  profile: Profile,
  ops: CommandOp[],
): { profile: Profile; applied: number } {
  let next = profile;
  let applied = 0;

  for (const op of ops) {
    if (!EXTENDED_OPS.has(op.op)) continue;
    switch (op.op) {
      case 'add_certification': {
        const key = nameKey(op.name);
        if (!key || next.certifications.some((c) => nameKey(c.name) === key)) break;
        next = {
          ...next,
          certifications: [
            ...next.certifications,
            {
              id: mintId(),
              name: copyPair(op.name),
              issuer: copyPair(op.issuer),
              date: op.date || '',
              url: op.url || '',
            },
          ],
        };
        applied += 1;
        break;
      }
      case 'remove_certification': {
        const filtered = next.certifications.filter((c) => c.id !== op.targetId);
        if (filtered.length !== next.certifications.length) {
          next = { ...next, certifications: filtered };
          applied += 1;
        }
        break;
      }
      case 'add_project': {
        const key = nameKey(op.name);
        if (!key || next.projects.some((p) => nameKey(p.name) === key)) break;
        next = {
          ...next,
          projects: [
            ...next.projects,
            {
              id: mintId(),
              name: copyPair(op.name),
              description: copyPair(op.description),
              technologies: [...(op.technologies ?? [])],
              url: op.url || '',
              date: op.date || '',
            },
          ],
        };
        applied += 1;
        break;
      }
      case 'remove_project': {
        const filtered = next.projects.filter((p) => p.id !== op.targetId);
        if (filtered.length !== next.projects.length) {
          next = { ...next, projects: filtered };
          applied += 1;
        }
        break;
      }
      case 'add_course': {
        const key = nameKey(op.name);
        if (!key || next.courses.some((c) => nameKey(c.name) === key)) break;
        next = {
          ...next,
          courses: [
            ...next.courses,
            {
              id: mintId(),
              name: copyPair(op.name),
              provider: copyPair(op.provider),
              date: op.date || '',
              url: op.url || '',
            },
          ],
        };
        applied += 1;
        break;
      }
      case 'remove_course': {
        const filtered = next.courses.filter((c) => c.id !== op.targetId);
        if (filtered.length !== next.courses.length) {
          next = { ...next, courses: filtered };
          applied += 1;
        }
        break;
      }
      case 'add_award': {
        const key = nameKey(op.name);
        if (!key || next.awards.some((a) => nameKey(a.name) === key)) break;
        next = {
          ...next,
          awards: [
            ...next.awards,
            {
              id: mintId(),
              name: copyPair(op.name),
              issuer: copyPair(op.issuer),
              date: op.date || '',
              description: copyPair(op.description),
            },
          ],
        };
        applied += 1;
        break;
      }
      case 'remove_award': {
        const filtered = next.awards.filter((a) => a.id !== op.targetId);
        if (filtered.length !== next.awards.length) {
          next = { ...next, awards: filtered };
          applied += 1;
        }
        break;
      }
      case 'add_volunteer': {
        const key = nameKey(op.role);
        if (!key || next.volunteer.some((v) => nameKey(v.role) === key)) break;
        next = {
          ...next,
          volunteer: [
            ...next.volunteer,
            {
              id: mintId(),
              role: copyPair(op.role),
              organization: copyPair(op.organization),
              startDate: op.startDate || '',
              endDate: op.endDate || '',
              description: copyPair(op.description),
            },
          ],
        };
        applied += 1;
        break;
      }
      case 'remove_volunteer': {
        const filtered = next.volunteer.filter((v) => v.id !== op.targetId);
        if (filtered.length !== next.volunteer.length) {
          next = { ...next, volunteer: filtered };
          applied += 1;
        }
        break;
      }
      case 'set_interests': {
        next = { ...next, interests: op.interests.map(copyPair) };
        applied += 1;
        break;
      }
    }
  }

  return { profile: next, applied };
}
