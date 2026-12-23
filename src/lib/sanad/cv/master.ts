import { createHash } from 'node:crypto';
import { z } from 'zod';
import { parseMailbox } from '../jobs/verify';
import { normalizeDigits, normalizeLoose } from '../../funnel/arabic';
import { CLAUSE_KINDS, clauseCap, type Clause, type ClauseKind, type MasterCv } from './types';
import { clauseSlots, refreshDates } from './structure';
import { collapseText, detectClauseLang, isLangNeutral } from './verbatim';
import { MasterWireSchema } from './wire';

export function validContact(kind: ClauseKind, text: string): boolean {
  if (kind === 'email') return parseMailbox(text) !== null;
  if (kind === 'phone') {
    const normalized = normalizeDigits(text.normalize('NFKC')).replace(/[\u2010-\u2015\u2212]/gu, '-');
    return /^[+\d\s().-]+$/.test(normalized) && /^(?:\D*\d){8,15}\D*$/.test(normalized);
  }
  if (kind === 'link') {
    if (!/^(?:https?:\/\/|(?:[a-z\d-]+\.)+[a-z]{2,}(?:[/:?#]|$))/i.test(text) || /\s/.test(text)) return false;
    try { const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
      return ['http:', 'https:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password; } catch { return false; }
  }
  return true;
}
/** «ده مش رقمي 010…», «010… غلط»: the customer turns this value down. «رقمي الجديد 010… مش رقمي القديم» gives it. */
const TURNED_DOWN = new RegExp([
  '(?:^| )(?:مش|ليس) (?:ده |دا )?(?:رقم|ايميل|بريد)\\S*(?: بتاعي)?(?: ده| دا)? contactvalue(?: |$)', '(?:^| )(?:مش|ليس) contactvalue(?: |$)',
  '(?:^| )contactvalue(?: ده| دا)? مش (?:صح|بتاعي|(?:رقم|ايميل|بريد)\\S*(?: بتاعي)?)(?: ده| دا| خالص| اصلا)?(?: (?:شيل|امسح|الغ|لغ|احذف|غير)\\S*)?$', '(?:^| )contactvalue(?: ده| دا)? (?:غلط|قديم|لغيه|الغيه|شيله|امسحه)(?: |$)',
].join('|'), 'u');
const turnsDown = (text: string, value: string): boolean => text.replaceAll(value, ' contactvalue ').split(/[،,؛.\n]/u).some(clause => TURNED_DOWN.test(normalizeLoose(clause)));
/** Only identifiers supplied in this reply; never infer a phone from the chat address. */
export function parseContactDetails(text: string): { email?: string; phone?: string; denied?: string[]; rest: string } {
  let rest = text;
  const emails = [...text.matchAll(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+/giu)]
    .map(m => m[0]).filter(v => validContact('email', v));
  const phoneSource = emails.reduce((source, email) => source.replaceAll(email, ' '), text);
  const phones = [...phoneSource.matchAll(/(?<![\p{L}\p{N}])(?:\+?[2٢۲][\s().-]*[0٠۰]|[0٠۰])[\s().-]*[1١۱][\s().-]*[0125٠١٢٥۰۱۲۵](?:[\s().-]*[0-9٠-٩۰-۹]){8}(?![\p{L}\p{N}])/gu)]
    .map(m => m[0]).filter(v => validContact('phone', v));
  // «رقمي X مش Y»: Y is turned down, so X alone is what they gave.
  const denied = [...new Set([...emails, ...phones])].filter(value => turnsDown(text, value));
  const one = (values: string[]) => { const kept = new Set(values.filter(value => !denied.includes(value))); return kept.size === 1 ? [...kept][0] : undefined; };
  const email = one(emails), phone = one(phones);
  for (const value of [email, phone, ...denied]) if (value) rest = rest.replaceAll(value, ' ');
  return { ...(email ? { email } : {}), ...(phone ? { phone } : {}), ...(denied.length ? { denied } : {}), rest };
}
export function makeClause(id: string, kind: ClauseKind, raw: string | null, origin: Clause['origin'],
  check: (text: string) => boolean | null): Clause | null {
  const full = collapseText(raw ?? '');
  if (!full || !validContact(kind, full)) return null;
  const text = full.slice(0, clauseCap(kind)).trim();
  return { id, kind, text, lang: detectClauseLang(text), origin, verbatim: full.length > clauseCap(kind) ? false : check(text) };
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  return JSON.stringify(value);
}
export function masterHash(master: Pick<MasterCv, 'clauses' | 'sections'>): string {
  // Empty and absent activities are identical. Preserve all pre-v3 approval/PDF/translation hashes.
  const { activities, ...legacy } = master.sections;
  const sections = activities?.length ? { ...legacy, activities } : legacy;
  return createHash('sha256').update(canonical({ clauses: master.clauses, sections })).digest('hex');
}
export function dominantClauseLang(clauses: Clause[]): MasterCv['lang'] {
  const voting = clauses.filter(c => !isLangNeutral(c));
  const ar = voting.filter(c => c.lang === 'ar').length, en = voting.length - ar;
  return !voting.length ? 'mixed' : ar >= en * 1.5 ? 'ar' : en >= ar * 1.5 ? 'en' : 'mixed';
}
/** Drafted lines carry no source evidence by design: an approved interview draft (#92) or Sanad's checked polish (#108). */
const drafted = (c: Clause): boolean => c.origin === 'customer_approved' || c.origin === 'sanad_polished';
const DRAFTED_KINDS: Record<'customer_approved' | 'sanad_polished', ClauseKind[]> = {
  customer_approved: ['summary', 'exp_bullet'], sanad_polished: ['headline', 'summary', 'exp_bullet'] };
export function finishMaster(master: MasterCv): MasterCv {
  master.sections.activities ??= [];
  refreshDates(master);
  // Stable ties retain source order, including wholly undated items at the end.
  master.sections.experiences.sort((a, b) => {
    const dated = (x: typeof a) => !!(x.start || x.end);
    if (dated(a) !== dated(b)) return dated(a) ? -1 : 1;
    const end = (x: typeof a) => x.end === 'present' ? '9999-99' : x.end ?? '';
    return end(b).localeCompare(end(a)) || (b.start ?? '').localeCompare(a.start ?? '');
  });
  master.lang = dominantClauseLang(master.clauses);
  master.reviewReasons = [
    ...(master.source.truncated ? ['truncated_intake' as const] : []),
    ...(!master.source.textLayer ? ['no_text_layer' as const] : []),
    ...(master.source.kinds.includes('voice_transcript') ? ['voice_source' as const] : []),
    ...(master.source.droppedKinds?.length || master.clauses.some(c => c.verbatim === false && (!drafted(c) || c.origin === 'sanad_polished')) ? ['not_verbatim' as const] : []),
  ];
  // A polished line built from unverified text is flagged false (polish.ts #16): it keeps the review warning.
  master.reviewRequired = !!master.source.truncated || !!master.source.droppedKinds?.length
    || master.clauses.some(c => !drafted(c) ? c.verbatim !== true : c.origin === 'sanad_polished' && c.verbatim === false);
  master.hash = masterHash(master);
  return master;
}
const id = z.string().regex(/^c[1-9]\d*$/), nullable = id.nullable();
const ym = z.string().regex(/^(?:19|20|21)\d{2}-(?:0\d|1[0-2])$/).nullable();
const sectionsSchema = MasterWireSchema.omit({ isCv: true }).extend({
  name: nullable, headline: nullable, summary: z.array(id).max(6),
  contact: z.object({ email: nullable, phone: nullable, location: nullable, links: z.array(id).max(4) }).strict(),
  experiences: z.array(z.object({ id: z.string().regex(/^x[1-9]\d*$/), title: id, company: nullable, location: nullable,
    dates: nullable, start: ym, end: z.union([ym, z.literal('present')]), bullets: z.array(id).max(20) }).strict()).max(12),
  education: z.array(z.object({ id: z.string().regex(/^e[1-9]\d*$/), degree: nullable, field: nullable, institution: nullable,
    dates: nullable, end: ym, notes: z.array(id).max(4) }).strict()).max(6),
  certifications: z.array(z.object({ id: z.string().regex(/^t[1-9]\d*$/), name: id, issuer: nullable, date: nullable }).strict()).max(20),
  courses: z.array(z.object({ id: z.string().regex(/^r[1-9]\d*$/), name: id, provider: nullable, date: nullable }).strict()).max(20),
  activities: z.array(z.object({ id: z.string().regex(/^a[1-9]\d*$/), name: id, organization: nullable, date: nullable }).strict()).max(12).default([]),
  skills: z.array(id).max(60),
  languages: z.array(z.object({ id: z.string().regex(/^l[1-9]\d*$/), name: id, level: nullable }).strict()).max(8),
  projects: z.array(z.object({ id: z.string().regex(/^p[1-9]\d*$/), name: id, description: nullable }).strict()).max(8),
}).strict();
const flatClause = z.object({ id, kind: z.enum(CLAUSE_KINDS), lang: z.enum(['ar', 'en']),
  text: z.string().min(1), verbatim: z.boolean().nullable(), origin: z.enum(['extracted', 'customer_edit', 'customer_approved', 'sanad_polished']) }).strict();
const snapshot = flatClause.refine(c => c.text.length <= clauseCap(c.kind) && c.text === collapseText(c.text)
  && c.lang === detectClauseLang(c.text) && validContact(c.kind, c.text), { path: ['text'] });
// A fallback summary cites every customer clause, so cites and evidence share the clause cap; restore holds at most
// one job's bullets (20) or the old summary (6).
const basis = z.object({ cites: z.array(id).max(1000), evidence: z.array(snapshot).max(1000),
  restore: z.array(snapshot).max(20), years: z.number().finite().nullable().optional() }).strict();
const masterSchema = z.object({
  schemaVersion: z.literal(1), version: z.number().int().positive(), hash: z.string().regex(/^[a-f0-9]{64}$/),
  lang: z.enum(['ar', 'en', 'mixed']), clauses: z.array(flatClause.extend({ basis: basis.optional() })).max(1000),
  sections: sectionsSchema,
  source: z.object({ kinds: z.array(z.enum(['pdf', 'image', 'text', 'voice_transcript'])).min(1), textLayer: z.boolean(), promptVersion: z.string().min(1), truncated: z.boolean().optional(), droppedKinds: z.array(z.enum(CLAUSE_KINDS)).optional() }).strict(),
  reviewRequired: z.boolean(), reviewReasons: z.array(z.enum(['not_verbatim', 'no_text_layer', 'voice_source', 'truncated_intake'])),
}).strict();
/** Validates a detached parsed shape, including legacy masters missing activities.
 * Safe before every persistence boundary; problems contain paths/codes only, never customer text. */
export function validateMaster(master: MasterCv): string[] {
  const parsed = masterSchema.safeParse(master);
  if (!parsed.success) return parsed.error.issues.map(issue => `${issue.path.join('.')}:${issue.code}`);
  // The date regex above validates MasterCv's template-literal date type.
  master = parsed.data as MasterCv;
  const problems: string[] = [], seen = new Set<string>(), used = new Set<string>();
  const byId = new Map(master.clauses.map(c => [c.id, c]));
  for (const c of master.clauses) {
    if ('basis' in c && (c.origin !== 'sanad_polished' || !c.basis || c.basis.restore.some(r => r.kind !== c.kind)))
      problems.push(`${c.id}:basis`);
    if (drafted(c) && !DRAFTED_KINDS[c.origin as keyof typeof DRAFTED_KINDS].includes(c.kind)) problems.push(`${c.id}:approved_kind`);
    if (seen.has(c.id)) problems.push(`${c.id}:duplicate`);
    seen.add(c.id);
    if (c.text !== collapseText(c.text) || c.text.length > clauseCap(c.kind)) problems.push(`${c.id}:text`);
    if (c.lang !== detectClauseLang(c.text) || !validContact(c.kind, c.text)) problems.push(`${c.id}:kind_value`);
  }
  for (const slot of clauseSlots(master.sections)) for (const ref of slot.ids) {
    if (byId.get(ref)?.kind !== slot.kind) problems.push(`${slot.section}:kind`);
    if (used.has(ref)) problems.push(`${ref}:duplicate_reference`);
    used.add(ref);
  }
  for (const c of master.clauses) if (!used.has(c.id)) problems.push(`${c.id}:orphan`);
  const items = [...master.sections.experiences, ...master.sections.education, ...master.sections.certifications,
    ...master.sections.courses, ...master.sections.activities, ...master.sections.languages, ...master.sections.projects];
  if (new Set(items.map(x => x.id)).size !== items.length) problems.push('items:duplicate');
  if (!master.sections.name && !master.sections.experiences.length && !master.sections.education.length) problems.push('empty');
  const expected = finishMaster(structuredClone(master));
  // Validate derived dates too, while preserving legacy order/hash/approval until a new version is made.
  const originalOrder = new Map(master.sections.experiences.map((x, i) => [x.id, i]));
  expected.sections.experiences.sort((a, b) => originalOrder.get(a.id)! - originalOrder.get(b.id)!);
  if (masterHash(expected) !== master.hash) problems.push('hash');
  if (expected.lang !== master.lang) problems.push('lang');
  if (expected.reviewRequired !== master.reviewRequired || JSON.stringify(expected.reviewReasons) !== JSON.stringify(master.reviewReasons)) problems.push('review');
  return problems;
}
