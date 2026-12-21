import { z } from 'zod';
import { normalizeLoose, normalizeDigits } from '../../funnel/arabic';
import { CLAUSE_KINDS, type MasterCv, type ClauseKind, type Clause, type ClauseLang } from './types';
import { clauseSlots } from './structure';
import { makeClause, parseContactDetails, validContact } from './master';
import { scanClaimTokens } from './claim-scan';
import { clauseNeedsTranslation } from './clause-language';
import { collapseText, verbatimChecker, normalizeVerbatim, isLangNeutral, separateAttachedWaw } from './verbatim';
import { convertCorrectionValue, convertedValueChecker, correctionLanguageMismatch, replaceCorrectionOccurrences } from './correction-values';

/** Add destinations: top-level slots, contact.<field>, <section>.<itemId>.<field>, or <section>.new.<field>.
 * Adding to an item section itself creates an item, starting with its required name/title.
 * Subsequent ops in the same list may target <section>.new.<field> for that newly created item.
 * `after` inserts after an existing clause in that exact list; it cannot target another item.
 */
export const CorrectionOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('replace'), clauseId: z.string(), text: z.string().max(100_000) }).strict(),
  z.object({ op: z.literal('delete'), clauseId: z.string() }).strict(),
  z.object({ op: z.literal('add'), section: z.string(), after: z.string().optional(), kind: z.enum(CLAUSE_KINDS), text: z.string().max(100_000) }).strict(),
]);
export type CorrectionOp = z.infer<typeof CorrectionOpSchema>;

export const ITEM_NEW_FIELDS: Record<string, Record<string, ClauseKind>> = {
  experiences: { title: 'exp_title', company: 'exp_company', location: 'exp_location', dates: 'exp_dates', bullets: 'exp_bullet' },
  education: { degree: 'edu_degree', field: 'edu_field', institution: 'edu_institution', dates: 'edu_dates', notes: 'edu_note' },
  certifications: { name: 'cert_name', issuer: 'cert_issuer', date: 'cert_date' },
  courses: { name: 'course_name', provider: 'course_provider', date: 'course_date' },
  activities: { name: 'activity_name', organization: 'activity_organization', date: 'activity_date' },
  languages: { name: 'language_name', level: 'language_level' },
  projects: { name: 'project_name', description: 'project_desc' },
};

const PLACEHOLDER_NOUNS = new Set([
  'خبره', 'خبرات', 'شغل', 'وظيفه', 'وظايف', 'عمل',
  'دوره', 'دورات', 'كورس', 'كورسات', 'شهاده', 'شهادات',
  'مهاره', 'مهارات', 'تعليم', 'دراسه', 'موهل', 'موهلات',
  'مشروع', 'مشاريع', 'لغه', 'لغات', 'حاجه', 'بند', 'معلومه',
  'experience', 'experiences', 'job', 'position', 'role', 'work',
  'course', 'courses', 'certificate', 'certificates', 'certification', 'certifications',
  'skill', 'skills', 'education', 'degree', 'project', 'projects',
  'language', 'languages', 'item',
  // Generic only: «تطوع» / «سفير» / volunteer / ambassador are real roles when the organization follows.
  'نشاط', 'انشطه', 'عضويه', 'عضويات', 'activity', 'activities', 'membership', 'memberships',
]);

const PLACEHOLDER_MODIFIERS = new Set([
  'جديد', 'جديده', 'حديث', 'حديثه', 'تاني', 'تانيه', 'اخر', 'اخري', 'اضافي', 'اضافيه', 'تدريبيه', 'تدريبي', 'عمليه', 'عملي',
  'new', 'recent', 'another', 'more', 'additional', 'placeholder', 'example',
]);

export function isGenericItemPlaceholder(text: string): boolean {
  const tokens = normalizeLoose(text).split(' ').filter(Boolean);
  if (!tokens.length) return false;
  let hasNoun = false;
  for (const token of tokens) {
    if (/^\d+$/u.test(token)) continue; // A requested count is not a title or a course name.
    if (PLACEHOLDER_NOUNS.has(token)) hasNoun = true;
    else if (!PLACEHOLDER_MODIFIERS.has(token)) return false;
  }
  return hasNoun;
}

function canCreateItem(section: string, kind: ClauseKind): boolean {
  if (section === 'experiences') return kind === 'exp_title';
  if (section === 'education') return ['edu_degree', 'edu_field', 'edu_institution', 'edu_dates'].includes(kind);
  if (section === 'certifications') return kind === 'cert_name';
  if (section === 'courses') return kind === 'course_name';
  if (section === 'activities') return kind === 'activity_name';
  if (section === 'languages') return kind === 'language_name';
  if (section === 'projects') return kind === 'project_name';
  return false;
}
function newItem(master: MasterCv, section: string, kind: ClauseKind): string | null {
  const s = master.sections;
  const next = (items: { id: string }[], prefix: string) => `${prefix}${Math.max(0, ...items.map(x => Number(x.id.slice(1)))) + 1}`;
  if (section === 'experiences' && kind === 'exp_title') {
    const id = next(s.experiences, 'x'); s.experiences.push({ id, title: '', company: null, location: null, dates: null, start: null, end: null, bullets: [] }); return `${section}.${id}.title`;
  }
  if (section === 'education' && ['edu_degree', 'edu_field', 'edu_institution', 'edu_dates'].includes(kind)) {
    const id = next(s.education, 'e'); s.education.push({ id, degree: null, field: null, institution: null, dates: null, end: null, notes: [] });
    return `${section}.${id}.${kind.slice(4)}`;
  }
  if (section === 'certifications' && kind === 'cert_name') {
    const id = next(s.certifications, 't'); s.certifications.push({ id, name: '', issuer: null, date: null }); return `${section}.${id}.name`;
  }
  if (section === 'courses' && kind === 'course_name') {
    const id = next(s.courses, 'r'); s.courses.push({ id, name: '', provider: null, date: null }); return `${section}.${id}.name`;
  }
  if (section === 'languages' && kind === 'language_name') {
    const id = next(s.languages, 'l'); s.languages.push({ id, name: '', level: null }); return `${section}.${id}.name`;
  }
  if (section === 'activities' && kind === 'activity_name') {
    const id = next(s.activities, 'a'); s.activities.push({ id, name: '', organization: null, date: null }); return `${section}.${id}.name`;
  }
  if (section === 'projects' && kind === 'project_name') {
    const id = next(s.projects, 'p'); s.projects.push({ id, name: '', description: null }); return `${section}.${id}.name`;
  }
  return null;
}
function deleteClause(master: MasterCv, id: string): Clause[] {
  const s = master.sections;
  s.experiences = s.experiences.filter(x => x.title !== id);
  s.certifications = s.certifications.filter(x => x.name !== id);
  s.courses = s.courses.filter(x => x.name !== id);
  s.activities = s.activities.filter(x => x.name !== id);
  s.languages = s.languages.filter(x => x.name !== id);
  s.projects = s.projects.filter(x => x.name !== id);
  for (const slot of clauseSlots(s)) slot.set(slot.ids.filter(ref => ref !== id));
  s.education = s.education.filter(x => x.degree || x.field || x.institution || x.dates || x.notes.length);
  const used = new Set(clauseSlots(s).flatMap(slot => slot.ids));
  const removed = master.clauses.filter(c => !used.has(c.id));
  master.clauses = master.clauses.filter(c => used.has(c.id));
  return removed;
}
// A field reference only disambiguates a kind that occurs once in the master.
const fieldReferences: Record<ClauseKind, string[]> = {
  name: ['name', 'my name', 'الاسم', 'اسمي'],
  headline: ['headline', 'job title', 'المسمى الوظيفي', 'العنوان الوظيفي'],
  summary: ['summary', 'profile summary', 'الملخص', 'النبذة', 'نبذة عني'],
  email: ['email', 'الايميل', 'البريد الالكتروني'],
  phone: ['phone', 'mobile', 'التليفون', 'التلفون', 'الموبايل', 'رقم التليفون', 'رقم الموبايل', 'رقمي'],
  location: ['address', 'location', 'العنوان', 'السكن', 'ساكن', 'عنواني', 'سكني', 'ساكنة', 'عايش', 'عايشة'],
  link: ['link', 'links', 'الرابط', 'اللينك'],
  exp_title: ['experience title', 'job title', 'المسمى الوظيفي'],
  exp_company: ['company', 'employer', 'الشركة', 'اسم الشركة'],
  exp_location: ['work location', 'مكان الشغل', 'مكان العمل'],
  exp_dates: ['employment dates', 'experience dates', 'تواريخ الشغل', 'مدة الشغل', 'خبرتي', 'خبرة', 'سنين الخبرة'],
  exp_bullet: ['experience bullet', 'work duties', 'المهام', 'المسؤوليات'],
  edu_degree: ['degree', 'المؤهل', 'الدرجة العلمية'],
  edu_field: ['major', 'field of study', 'التخصص'],
  edu_institution: ['university', 'institution', 'الجامعة', 'المعهد'],
  edu_dates: ['education dates', 'graduation date', 'تاريخ التخرج'],
  edu_note: ['education notes', 'ملاحظات التعليم'],
  cert_name: ['certification', 'certificate name', 'اسم الشهادة'],
  cert_issuer: ['certificate issuer', 'جهة اصدار الشهادة'],
  cert_date: ['certificate date', 'تاريخ الشهادة'],
  course_name: ['course', 'اسم الكورس', 'اسم الدورة'],
  course_provider: ['course provider', 'جهة الكورس', 'جهة الدورة'],
  course_date: ['course date', 'تاريخ الكورس', 'تاريخ الدورة'],
  activity_name: ['activity', 'membership', 'ambassador', 'volunteer', 'اسم النشاط', 'اسم العضوية'],
  activity_organization: ['activity organization', 'جهة النشاط', 'جهة العضوية'],
  activity_date: ['activity date', 'تاريخ النشاط', 'تاريخ العضوية'],
  skill: ['skill', 'skills', 'المهارة', 'المهارات'],
  language_name: ['language', 'اللغة'],
  language_level: ['language level', 'مستوى اللغة'],
  project_name: ['project', 'اسم المشروع'],
  project_desc: ['project description', 'وصف المشروع'],
};
function matchesFieldReference(message: string, reference: string): boolean {
  const ref = normalizeVerbatim(reference);
  if (message.includes(` ${ref} `)) return true;
  if (!/^(?=\p{Script=Arabic})\p{L}/u.test(ref)) return false;
  const prefixes = ref.startsWith('ال') ? ['و', 'ف', 'ب', 'ل', 'ك'] : ['و', 'ف', 'ب', 'ل', 'ك', 'وب', 'ول', 'وال', 'بال', 'لل'];
  // Prefix the complete reference: only its first word may carry the proclitic,
  // and the reference must still start and end at normalized word boundaries.
  return prefixes.some(prefix => message.includes(` ${prefix}${ref} `));
}
/** Specific owning names outrank a shared title or repeated duty. A preservation
 * instruction is never evidence that its item should be edited. Works across item sections. */
function correctionOwners(master: MasterCv, correction: string) {
  const slots = clauseSlots(master.sections), message = ` ${normalizeVerbatim(correction)} `;
  const selected = new Map<string, { names: Set<string>; owners: Set<string> }>(), preserved = new Set<string>();
  for (const slot of slots.filter(s => /\.(?:company|institution|organization|provider|issuer|name|title)$/u.test(s.section))) {
    const [parent, item] = slot.section.split('.');
    if (!item) continue;
    for (const id of slot.ids) {
      const name = normalizeVerbatim(master.clauses.find(c => c.id === id)?.text ?? '');
      if (!name || !message.includes(` ${name} `)) continue;
      const key = `${parent}.${item}`;
      if (message.includes(` leave ${name} unchanged `) || message.includes(` keep ${name} unchanged `)
        || message.includes(` سيب ${name} زي ما هو `) || message.includes(` متغيرش ${name} `)) {
        preserved.add(key); continue;
      }
      const candidates = selected.get(parent) ?? { names: new Set<string>(), owners: new Set<string>() };
      candidates[/\.(?:name|title)$/u.test(slot.section) ? 'names' : 'owners'].add(key);
      selected.set(parent, candidates);
    }
  }
  return {
    allows(section: string) {
      const [parent, item] = section.split('.'), key = `${parent}.${item}`;
      if (preserved.has(key)) return false;
      const candidates = selected.get(parent);
      if (!candidates) return true;
      const shared = [...candidates.owners].filter(id => candidates.names.has(id));
      const ids = shared.length ? new Set(shared) : candidates.owners.size ? candidates.owners : candidates.names;
      return ids.has(key);
    },
    local: /\bonly\b|\b(?:leave|keep)\b.+\bunchanged\b|فقط|بس|متغيرش|زي ما هو/u.test(message),
  };
}
export function correctionTargetsBound(master: MasterCv, ops: CorrectionOp[], correction: string): boolean {
  if (correctionItemMissing(master, correction)) return false;
  const message = ` ${normalizeVerbatim(correction)} `;
  const slots = clauseSlots(master.sections);
  const owners = correctionOwners(master, correction);
  const mentions = (id: string) => {
    const clause = master.clauses.find(c => c.id === id);
    const text = normalizeVerbatim(clause?.text ?? '');
    if (clause?.kind === 'language_name' && (text === 'english' || text === 'arabic')) {
      const alias = text === 'english' ? 'انجليزي' : 'عربي';
      if (matchesFieldReference(message, alias) || matchesFieldReference(message, 'ال' + alias)) return true;
    }
    return !!text && message.includes(` ${text} `);
  };
  const itemSlots = (id: string) => {
    const path = slots.find(s => s.ids.includes(id))?.section.split('.');
    return path?.length === 3 ? slots.filter(s => s.section.startsWith(`${path[0]}.${path[1]}.`)) : [];
  };
  const identifying = (id: string) => itemSlots(id).filter(s =>
    /\.(?:title|company|name|institution|organization)$/u.test(s.section)).flatMap(s => s.ids);
  // A named item binds its own fields. Deleting its required name also binds the
  // redundant deletes of children which the first deletion will remove.
  const deletedItems = new Set(ops.filter(op => op.op === 'delete' && mentions(op.clauseId)
    && slots.some(s => s.ids.includes(op.clauseId) && /\.(?:title|name)$/u.test(s.section)))
    .flatMap(op => op.op === 'delete' ? itemSlots(op.clauseId).flatMap(s => s.ids) : []));
  return ops.every(op => {
    const section = op.op === 'add' ? op.section : slots.find(s => s.ids.includes(op.clauseId))?.section;
    // New items have no existing owner; their sequential references are checked on application.
    if (section?.split('.').length === 3 && slots.some(s => s.section.startsWith(section.split('.').slice(0, 2).join('.') + '.'))
      && !owners.allows(section)) return false;
    if (op.op === 'add') return true;
    const target = master.clauses.find(c => c.id === op.clauseId);
    if (!target) return true; // Invalid ids are rejected by the operation validator.
    if (op.op === 'delete' && deletedItems.has(target.id)) return true;
    // Cross-script replacements can now change the master, so they need the same binding.
    const text = normalizeVerbatim(target.text);
    const sameKind = master.clauses.filter(c => c.kind === target.kind);
    if (op.op === 'replace' && target.kind === 'headline' && message.includes(` انا ${normalizeVerbatim(op.text)} `)) return true;
    if (op.op === 'replace' && master.sections.education.length === 1
      && ['edu_degree', 'edu_field', 'edu_institution', 'edu_dates'].includes(target.kind)
      && matchesFieldReference(message, 'التعليم')) return true;
    return (sameKind.length === 1 && fieldReferences[target.kind].some(ref => matchesFieldReference(message, ref)))
      || identifying(target.id).some(mentions)
      || (!!text && message.includes(` ${text} `))
      || text.split(' ').some(word => /^\p{L}{3,}$/u.test(word) && message.includes(` ${word} `)
        && !sameKind.some(c => c.id !== target.id && normalizeVerbatim(c.text).split(' ').includes(word)));
  });
}

/** Bind duties before validation. Never redirect a named job, a new item or an invalid id. */
export function bindDutyAdds(master: MasterCv, ops: CorrectionOp[], correction: string, selected?: string) {
  const jobs = master.sections.experiences;
  const current = jobs.filter(x => x.end === 'present');
  const owners = correctionOwners(master, correction);
  const named = jobs.filter(x => owners.allows(`experiences.${x.id}.bullets`));
  const previous = /\b(?:previous|former|past) (?:job|role|position)\b|(?:شغلي|الشغل|الوظيفه|الشركه) (?:السابقه?|القديمه?|اللي فاتت?)/u.test(normalizeVerbatim(correction));
  for (const op of ops) {
    if (op.op !== 'add' || op.kind !== 'exp_bullet') continue;
    const unresolved = op.section === 'experiences.unspecified.bullets' || op.section === 'experiences.previous.bullets';
    if (!unresolved && !jobs.some(x => op.section === `experiences.${x.id}.bullets`)) continue;
    if (!unresolved && !selected && named.length < jobs.length) continue; // Existing owner checks reject wrong targets.
    const target = selected ?? (named.length === 1 ? named[0].id
      : !previous && op.section !== 'experiences.previous.bullets' && current.length === 1 ? current[0].id : undefined);
    if (!target) {
      const text = (id: string | null) => master.clauses.find(c => c.id === id)?.text ?? null;
      return jobs.map(x => ({ id: x.id, title: text(x.title)!, company: text(x.company) }));
    }
    op.section = `experiences.${target}.bullets`;
  }
  return null;
}

/** Only explicit experience selectors in the same script. Accept partial names;
 * unfamiliar phrasing/transliterations are left to the model rather than guessed. */
export function correctionItemMissing(master: MasterCv, correction: string): boolean {
  const message = normalizeVerbatim(correction);
  const selector = message.match(/(?:خبرتي|خبره|عملي|شغلي) (?:في|ب) (.+?) الي /u)?.[1]
    ?? message.match(/\b(?:job|role|experience|position) at (.+?) to /u)?.[1];
  if (!selector) return false;
  const names = master.clauses.filter(c => c.kind === 'exp_company').map(c => normalizeVerbatim(c.text));
  const arabic = /(?=\p{Script=Arabic})\p{L}/u;
  if (!names.length || !names.some(name => arabic.test(name) === arabic.test(selector))) return false;
  return !names.some(name => ` ${name} `.includes(` ${selector} `) || ` ${selector} `.includes(` ${name} `));
}

function replacementKindMatches(kind: ClauseKind, text: string): boolean {
  // Calendar values cannot silently become a title, summary or duty. Conversely,
  // arbitrary prose is not a date. Keep free-form durations and named months valid.
  if (kind === 'name' || kind === 'headline') {
    const contact = parseContactDetails(text);
    if (contact.email || contact.phone || validContact('phone', text) || text.includes('@')) return false;
  }
  const normalized = normalizeDigits(text).trim();
  const calendar = /^(?:19|20|21)\d{2}(?:\s*[-–—/]\s*(?:(?:19|20|21)\d{2}|present|now|الآن|حتي الآن))?$/iu.test(normalized);
  const dateKind = /_(?:date|dates)$/u.test(kind);
  if (calendar && !dateKind) return false;
  return !dateKind || /\d/u.test(normalized)
    || /\b(?:years?|months?|present|current|ongoing)\b|سن(?:[هة]|تين|تان|وات|ين)|شهر|شهور|اشهر|الآن|حاليا/iu.test(normalized);
}
export function renderCorrectionChanges(changes: string[]): string {
  return [...changes.slice(0, 5), ...(changes.length > 5 ? [`و ${changes.length - 5} تعديلات تانية`] : [])].join('\n');
}
export interface CorrectionLanguageAsk { text: string; lang: ClauseLang }
export type ResolveTranslation = (source: Clause, lang: ClauseLang) => string | null;
const translatedNote = ' (اتترجمت من كلامك)';
/** Deduplicate complete new-item groups, not their individual fields: two jobs
 * may legitimately share a title while having different companies or dates. */
function uniqueCorrectionOps(ops: CorrectionOp[]): CorrectionOp[] {
  const seen = new Set<string>(), result: CorrectionOp[] = [];
  const keyOf = (op: CorrectionOp) => JSON.stringify(op.op === 'add' ? [op.op, op.section, op.kind, op.text, op.after]
    : op.op === 'replace' ? [op.op, op.clauseId, op.text] : [op.op, op.clauseId]);
  for (let i = 0; i < ops.length;) {
    const first = ops[i++], group = [first];
    if (first.op === 'add' && canCreateItem(first.section, first.kind)) {
      while (i < ops.length) {
        const next = ops[i];
        if (next.op !== 'add' || !next.section.startsWith(`${first.section}.`)) break;
        group.push(next); i++;
      }
    }
    const fields = new Set<string>();
    const unique = group.filter(op => { const key = keyOf(op); if (fields.has(key)) return false; fields.add(key); return true; });
    const key = JSON.stringify(unique.map(keyOf));
    if (!seen.has(key)) { seen.add(key); result.push(...unique); }
  }
  return result;
}
function slotLanguage(master: MasterCv, section: string, kind: ClauseKind, after?: string): ClauseLang | null {
  const slots = clauseSlots(master.sections), slot = slots.find(s => s.section === section);
  const ids = after ? [after] : slot?.ids.length ? slot.ids
    : slots.filter(s => s.section.startsWith(section.includes('.') ? section.slice(0, section.lastIndexOf('.') + 1) : `${section}.`)
      && (section.includes('.') || s.kind === kind)).flatMap(s => s.ids);
  const langs = new Set(master.clauses.filter(c => ids.includes(c.id) && !isLangNeutral(c)).map(c => c.lang));
  return langs.size === 1 ? [...langs][0] : null;
}
/** Atomic on a detached master: callers discard it on any invalid operation. */
export function applyCorrectionOps(master: MasterCv, ops: CorrectionOp[], correction: string, changes: string[] = [],
  asks: CorrectionLanguageAsk[] = [], propagated: string[] = [], deferTranslation = false, resolveTranslation?: ResolveTranslation): boolean {
  if (ops.length > 20) return false;
  master.sections.activities ??= [];
  if (!correctionTargetsBound(master, ops, correction)) return false;
  let serial = Math.max(0, ...master.clauses.map(c => Number(c.id.slice(1))));
  const literal = verbatimChecker(correction, !!correction.trim());
  // In a correction the replacement verb and adjacent company/provider delimit
  // fields. Recheck the literal source with separators, preserving qualifiers.
  let fields = correction.replace(/(^replace [^\n]+? with|^change [^\n]+? title to|إلى|اشتغلت|المستوى)\s+/gimu, '$1: ')
    .replace(/(^|\s)(كورس|دورة|دوره)\s+/gu, '$1$2: ').replace(/\s+(خدته|أخدته|اخدته)\s+/gu, ' : $1 ')
    .replace(/\s+at\s+/giu, ' : at ').replace(/\.\s+/gu, '. : ');
  fields = separateAttachedWaw(fields);
  // Spoken fact lists have no punctuation. Recover field boundaries at explicit labels
  // and year markers, keeping the complete text (including credential qualifiers).
  fields = fields.replace(/\s+(?=(?:سن[هة] +)?[12١٢][0-9٠-٩]{3}(?!\d)|جامع[هة] |و (?:خدت|اخدت|أخدت|التعليم) )/gu, ' : ')
    .replace(/(^|\s)(كورس|دورة|دوره|التعليم|عندي|انا|أنا)\s+/gu, '$1$2: ');
  for (const op of ops) {
    if (op.op === 'add' && ['exp_company', 'course_provider'].includes(op.kind) && op.text.trim())
      fields = fields.replaceAll(' ' + op.text, () => ' : ' + op.text);
  }
  const separated = verbatimChecker(fields, !!correction.trim());
  const check = (text: string, kind?: ClauseKind) => literal(text, kind) || separated(text, kind);
  const replacements: { old: Clause; text: string; verbatim: boolean | null }[] = [];
  const original = new Map(master.clauses.map(c => [c.id, c.text]));
  const removedIds = new Set<string>();
  const lastNewItem = new Map<string, string | null>();
  const translatedCourses = new Map<string, number>();
  const owners = correctionOwners(master, correction);
  const originalSlots = clauseSlots(master.sections);
  function value(id: string, text: string, kind: ClauseKind, lang: ClauseLang | null, sourceKind = kind) {
    if (deferTranslation) return { text, check: (t: string) => check(t) };
    const date = /_dates?$/u.test(sourceKind);
    if (!date && !isLangNeutral({ kind, text }) && master.lang !== 'mixed') lang ??= master.lang;
    if (!lang || !correctionLanguageMismatch(text, lang, kind)) return { text, check: (t: string) => check(t, kind) };
    const converted = convertCorrectionValue(text, lang);
    const derived = convertedValueChecker(text, lang, t => check(t, kind));
    if (converted && derived(converted)) return { text: converted, check: derived };
    if (resolveTranslation && !date && !isLangNeutral({ kind, text })) {
      const source = makeClause(id, sourceKind, text, 'customer_edit', t => check(t, sourceKind));
      if (!source?.verbatim) return { text, check: () => false };
      if (!clauseNeedsTranslation(source, lang)) return { text, check: (t: string) => check(t, sourceKind) };
      if (!scanClaimTokens(text).some(t => ['email', 'phone', 'url'].includes(t.kind))) {
        const resolved = resolveTranslation(source, lang);
        if (resolved !== null) return { text: resolved, check: (t: string) => t === collapseText(resolved),
          translated: resolved !== source.text, target: lang };
      }
    }
    if (!asks.some(a => a.lang === lang && a.text === text)) asks.push({ text, lang });
    return null;
  }
  for (const op of uniqueCorrectionOps(ops)) {
    if (op.op === 'delete') {
      const old = master.clauses.find(c => c.id === op.clauseId);
      if (!old) {
        if (removedIds.has(op.clauseId)) continue;
        return false;
      }
      const removed = deleteClause(master, op.clauseId);
      removed.forEach(c => removedIds.add(c.id));
      changes.push(removed.length > 1
        ? `− اتحذف البند بكل تفاصيله (${removed.length} بنود): ${removed.map(c => c.text.length > 60 ? `${c.text.slice(0, 59)}…` : c.text).join('؛ ')}`
        : `− ${old.text}`);
      continue;
    }
    if (op.op === 'replace') {
      const index = master.clauses.findIndex(c => c.id === op.clauseId);
      if (index < 0) return false;
      const old = master.clauses[index];
      if (!replacementKindMatches(old.kind, op.text)) return false;
      // Contacts must be explicitly supplied; review flags do not authorize new identifiers.
      if (['phone', 'email', 'link'].includes(old.kind) && check(op.text, old.kind) !== true) return false;
      const next = value(old.id, op.text, old.kind, isLangNeutral(old) ? null : old.lang);
      if (!next) continue;
      const clause = makeClause(op.clauseId, old.kind, next.text, 'customer_edit', next.check);
      if (!clause || clause.verbatim === false) return false;
      if (clause.text === old.text) continue;
      changes.push(`${old.text} → ${clause.text}` + (next.translated ? translatedNote : '')); master.clauses[index] = clause;
      replacements.push({ old, text: op.text, verbatim: clause.verbatim }); continue;
    }
    let section = op.section;
    if (!replacementKindMatches(op.kind, op.text)) return false;
    if ((op.kind === 'exp_title' || op.kind === 'course_name') && /^\d+$/u.test(normalizeLoose(op.text))) return false;
    if (['phone', 'email', 'link'].includes(op.kind) && check(op.text, op.kind) !== true) return false;
    const newRef = /^([a-z]+)\.new\.([a-z]+)$/.exec(section);
    if (newRef) {
      const [, parent, field] = newRef;
      if (!Object.hasOwn(ITEM_NEW_FIELDS, parent) || !Object.hasOwn(ITEM_NEW_FIELDS[parent], field)
        || ITEM_NEW_FIELDS[parent][field] !== op.kind || !lastNewItem.has(parent)) return false;
      const createdId = lastNewItem.get(parent);
      if (!createdId) {
        if (op.after) return false;
        continue;
      }
      section = `${parent}.${createdId}.${field}`;
    }
    let slot = clauseSlots(master.sections).find(s => s.section === section);
    if (slot && (slot.kind !== op.kind || (!slot.list && slot.ids.length) || (op.after && (!slot.list || !slot.ids.includes(op.after))))) return false;
    if (!slot && (!canCreateItem(section, op.kind) || op.after)) return false;
    if ((!slot || op.kind === 'skill') && isGenericItemPlaceholder(op.text)) return false;
    const next = value(`c${serial + 1}`, op.text, op.kind, slotLanguage(master, section, op.kind, op.after));
    // Do not create an empty item when its first clause needs customer wording.
    if (!next) {
      if (!slot) lastNewItem.set(section, null);
      continue;
    }
    if (op.kind === 'skill' && isGenericItemPlaceholder(next.text)) return false;
    if (!slot) {
      if (isGenericItemPlaceholder(next.text)) return false;
      const path = newItem(master, section, op.kind);
      if (!path) return false;
      lastNewItem.set(section, path.split('.')[1]);
      slot = clauseSlots(master.sections).find(s => s.section === path);
    }
    if (!slot || slot.kind !== op.kind || (!slot.list && slot.ids.length) || (op.after && !slot.list)) return false;
    const afterIndex = op.after ? slot.ids.indexOf(op.after) : slot.ids.length - 1;
    if (op.after && afterIndex < 0) return false;
    const clause = makeClause(`c${++serial}`, op.kind, next.text, 'customer_edit', next.check);
    if (!clause || clause.verbatim === false) return false;
    // A staged title still has its source wording. Its children must inherit the target language.
    if (next.target && !next.translated) clause.lang = next.target;
    if (next.translated && op.kind === 'course_name') translatedCourses.set(clause.id, changes.length);
    const course = op.kind === 'course_date' && master.sections.courses.find(c => c.id === section.split('.')[1]);
    const nameIndex = course ? translatedCourses.get(course.name) : undefined;
    if (nameIndex !== undefined) changes[nameIndex] = changes[nameIndex].slice(0, -translatedNote.length) + ` — ${clause.text}${translatedNote}`;
    else changes.push(`+ ${clause.text}` + (next.translated ? translatedNote : ''));
    const ids = [...slot.ids]; ids.splice(afterIndex + 1, 0, clause.id); slot.set(ids); master.clauses.push(clause);
  }
  for (const replacement of deferTranslation ? [] : replacements) {
    // Experience durations can repeat in prose, even though their source is a date slot.
    const phraseSource = isProse(replacement.old.kind) || replacement.old.kind === 'exp_dates';
    if (phraseSource && normalizeVerbatim(replacement.old.text).split(' ').length < 2) continue;
    for (let i = 0; i < master.clauses.length; i++) {
      const old = master.clauses[i];
      if (old.origin === 'sanad_polished' && old.basis) continue; // Rechecked once against the final corrected master.
      // Match original content as well, so one replacement cannot cascade through a value
      // just introduced by another operation in this same correction.
      const source = original.get(old.id);
      if (owners.local) {
        const sourceSlot = originalSlots.find(s => s.ids.includes(replacement.old.id))?.section;
        const targetSlot = originalSlots.find(s => s.ids.includes(old.id))?.section;
        const owner = sourceSlot?.split('.').slice(0, 2).join('.');
        if (!sourceSlot || sourceSlot.split('.').length !== 3 || !targetSlot?.startsWith(`${owner}.`)) continue;
      }
      const matchingHeadline = replacement.old.kind === 'exp_title' && old.kind === 'headline';
      if (old.id === replacement.old.id || !source) continue;
      if (phraseSource) {
        if (!isProse(old.kind) || replaceCorrectionOccurrences(source, replacement.old.text, '') === source
          || replaceCorrectionOccurrences(old.text, replacement.old.text, '') === old.text) continue;
      } else if (!matchingHeadline || source !== replacement.old.text || old.text !== replacement.old.text) continue;
      const next = value(replacement.old.id, replacement.text, old.kind, isLangNeutral(old) ? null : old.lang, replacement.old.kind);
      if (!next) continue;
      const text = phraseSource ? replaceCorrectionOccurrences(old.text, replacement.old.text, next.text) : next.text;
      const clause = makeClause(old.id, old.kind, text, 'customer_edit', () => (old.verbatim === true || old.origin === 'customer_approved' || old.origin === 'sanad_polished') && replacement.verbatim === true && next.check(next.text) === true);
      if (!clause || clause.verbatim === false) return false;
      master.clauses[i] = clause;
      const change = `${old.text} → ${clause.text}` + (next.translated ? translatedNote : '');
      changes.push(change); propagated.push(change);
    }
  }
  return true;
}

function isProse(kind: ClauseKind): boolean {
  return kind === 'summary' || kind === 'exp_bullet' || kind === 'edu_note' || kind === 'project_desc';
}
