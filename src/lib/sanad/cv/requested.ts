import type { OnboardingAnswers, NoticePeriod } from '../funnel/types';
import type { MasterAnswers } from './store';
import type { JobBrief } from './job-brief';
import { formatAnswer, template, type AnswerKey, type Segment } from './segments';
import { normalizeVerbatim } from './verbatim';

export interface RequestedContext { answers: OnboardingAnswers; masterAnswers?: MasterAnswers; lang: 'en' | 'ar' }
const NOTICE = {
  en: { immediate: 'immediate', two_weeks: 'two weeks', one_month: 'one month', more: 'more than one month' },
  ar: { immediate: 'فورًا', two_weeks: 'أسبوعان', one_month: 'شهر', more: 'أكثر من شهر' },
};
export const formatNoticePeriod = (value: NoticePeriod, lang: 'ar' | 'en'): string => {
  const text = NOTICE[lang][value];
  if (!text) throw new Error('Unknown notice period');
  return text;
};
export const formatNoticeEn = (value: NoticePeriod): string => formatNoticePeriod(value, 'en');
export const formatNoticeAr = (value: NoticePeriod): string => formatNoticePeriod(value, 'ar');
/** This exact answer map is also passed to the provenance validator. */
export function requestedAnswerValues(ctx: RequestedContext): Partial<Record<AnswerKey, string>> {
  return {
    ...(ctx.answers.noticePeriod ? { notice_period: formatNoticePeriod(ctx.answers.noticePeriod, ctx.lang) } : {}),
    ...(ctx.masterAnswers?.expected_salary ? { expected_salary: ctx.masterAnswers.expected_salary.text } : {}),
    ...(ctx.masterAnswers?.current_salary ? { current_salary: ctx.masterAnswers.current_salary.text } : {}),
  };
}
export function answerRequestedFields(brief: JobBrief, ctx: RequestedContext): {
  lines: Segment[][]; needsAnswer: { kind: string; label: string }[];
} {
  const lines: Segment[][] = [], needsAnswer: { kind: string; label: string }[] = [];
  const values = requestedAnswerValues(ctx);
  for (const field of brief.requestedFields) {
    if (field.kind === 'code' && field.value) {
      lines.push([template(`code.${ctx.lang}`), { kind: 'job', field: 'code', text: field.value }]);
    } else if (field.kind !== 'other' && field.kind !== 'code' && values[field.kind]?.trim()) {
      const label = field.kind === 'notice_period' ? 'notice' : field.kind === 'expected_salary' ? 'expected' : 'current';
      lines.push([template(`${label}.${ctx.lang}`), { kind: 'answer', key: field.kind, text: formatAnswer(field.kind, values[field.kind]) }]);
    } else needsAnswer.push({ kind: field.kind, label: field.label });
  }
  return { lines, needsAnswer };
}

const applicantReferences = new Set(['your name', 'applicant name', "applicant's name", 'اسم المتقدم', 'اسم مقدم الطلب', 'اسمك'].map(normalizeVerbatim));
const subjectReferences = new Set(['job title', 'position title', 'position name', 'اسم الوظيفة', 'المسمى الوظيفي',
  'code', 'job code', 'application code', 'reference', 'reference number', 'ref', 'كود', 'رمز', 'مرجع', 'رقم الوظيفة', 'رقم الإعلان',
  ...applicantReferences].map(normalizeVerbatim));
const referencePattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...subjectReferences].sort((a, b) => b.length - a.length).join('|').replace(/ /g, '\\s+')})(?![\\p{L}\\p{N}])`, 'gu');
function subjectTemplate(text: string) {
  // Normalize words without erasing punctuation that is not a template separator.
  const value = text.normalize('NFKC').replace(/\bapplicant['’]s\b/giu, 'applicant s')
    .replace(/[\p{L}\p{N}\p{M}]+/gu, normalizeVerbatim);
  let reference = false, applicant = false;
  const remainder = value.replace(referencePattern, (phrase: string, offset: number) => {
    // Concrete codes remain literal words, including when mixed with placeholders.
    if (/^(?:job code|application code|code|reference(?: number)?|ref)$/u.test(phrase)
      && /^\s+[\p{L}\p{N}-]*\p{N}[\p{L}\p{N}-]*/u.test(value.slice(offset + phrase.length))) return phrase;
    reference = true;
    applicant ||= applicantReferences.has(normalizeVerbatim(phrase));
    return ' ';
  }).replace(/(?<![\p{L}\p{N}])(?:and|or|و|او)(?![\p{L}\p{N}])|[-–—|/,+&_:()[\]\s]/gu, '').trim();
  return { reference, template: applicant || (reference && !remainder), remainder };
}
/** Strip presentation labels/quotes while preserving punctuation inside the literal subject. */
function subjectValue(instruction: string): { value: string; surrounding: string } | null {
  const unquote = (s: string) => s.trim().replace(/^["'“«]|["'”»]$/gu, '').trim();
  const clean = (s: string) => {
    const value = unquote(unquote(s).replace(/^(?:subject(?: line)?|العنوان|الموضوع)\s*[:：]\s*/iu, ''));
    return { value, surrounding: '' };
  };
  const outerQuoted = /^["'“«].*["'”»]$/u.test(instruction.trim());
  const raw = unquote(instruction);
  const labelled = /^(?:subject(?: line)?|العنوان|الموضوع)\s*[:：]\s*(.+)$/iu.exec(raw);
  if (labelled) return clean(labelled[1]);
  if (outerQuoted) return clean(raw);
  const quoted = /["'“«]([^"'”»]+)["'”»]|(\[[^\]]+\])/u.exec(raw);
  if (quoted) return { ...clean(quoted[1] ?? quoted[2]),
    surrounding: raw.slice(0, quoted.index) + ' ' + raw.slice(quoted.index + quoted[0].length) };
  const asSubject = /^(?:please\s+)?(?:use(?: exactly)?|put|write)\s+(.+?)\s+as (?:the )?subject(?: line)?[.!]?$/iu.exec(raw);
  if (asSubject && !/job title|position (?:title|name)|name|code|reference|ref\b/iu.test(asSubject[1])) return clean(asSubject[1]);
  return null;
}
// {…} is always a template. […], <…> and «…» are templates only when they name a field: «[Mechanical Engineer]» is a
// literal subject (its MIME checks still apply), «محاسب» is quoted text and [ACC-24] a concrete routing code.
const placeholderField = /^(?:(?:your|applicant s|applicants|candidate s|candidates)\s+)?(?:full\s+)?(?:name|role|position|title|job|vacancy|job title|position title|position name|job name|code|job code|application code|ref|ref no|reference|reference no|reference number)$|^(?:الاسم|اسمك|الاسم بالكامل|الوظيفة|اسم الوظيفة|المسمى|المسمى الوظيفي|الكود|رقم الوظيفة|رقم الاعلان|رقم الإعلان|المرجع)$/u;
export function hasPlaceholder(text: string): boolean {
  for (const m of text.matchAll(/\{[^}]*\}|\[([^\]]*)\]|<([^>]*)>|«([^»]*)»/gu)) {
    const inner = m[1] ?? m[2] ?? m[3];
    if (inner === undefined) return true;
    if (placeholderField.test(inner.normalize('NFKC').toLowerCase().replace(/['’]/gu, ' ').replace(/[_\-.]+/gu, ' ').replace(/\s+/gu, ' ').trim())) return true;
  }
  return false;
}
export function literalSubject(instruction: string): string | null {
  const subject = subjectValue(instruction);
  return subject && !hasPlaceholder(instruction) && !subjectTemplate(subject.surrounding).reference && !subjectTemplate(subject.value).template ? subject.value : null;
}
export function subjectSegments(brief: JobBrief, name: Segment | null): Segment[] | null {
  const instruction = brief.subjectInstruction;
  if (!instruction) return [template(`subject.${brief.language === 'ar' ? 'ar' : 'en'}`), { kind: 'job', field: 'title', text: brief.title }];
  if (hasPlaceholder(instruction)) {
    // A quoted field instruction can be resolved by the code below. Mixed
    // templates cannot be reconstructed without losing fixed text or order.
    const field = subjectValue(instruction);
    if (!field || !subjectReferences.has(normalizeVerbatim(field.value))
      || field.surrounding && !/^اكتب\s+في الموضوع$/u.test(field.surrounding.trim())) return null;
  }
  const literal = literalSubject(instruction);
  if (literal) return [{ kind: 'job', field: 'subject', text: literal }];
  const value = subjectValue(instruction);
  const classification = value ? subjectTemplate(value.value) : null;
  if (classification?.template && classification.remainder) return null;
  const quoted = /["'“«]([^"'”»]+)["'”»]|(\[[^\]]+\])/u.exec(instruction);
  const fragment = quoted ? literalSubject(quoted[0]) : null;
  const codeValue = brief.requestedFields.find(f => f.kind === 'code' && f.value)?.value;
  const quotedTitle = fragment !== null && normalizeVerbatim(fragment) === normalizeVerbatim(brief.title);
  const quotedCode = fragment !== null && !!codeValue && normalizeVerbatim(fragment) === normalizeVerbatim(codeValue);
  if (fragment !== null && !quotedTitle && !quotedCode) return null;
  const title = quotedTitle || /job title|position (?:title|name)|اسم الوظيفة|اسم الوظيفه|المسمى الوظيفي/iu.test(instruction);
  const code = quotedCode || /\b(?:code|reference|ref)\b|كود|رمز|مرجع|رقم\s+(?:الوظيفة|الإعلان)/iu.test(instruction);
  const applicant = /(?:applicant(?:['’]s)?|your)\s+name|اسم المتقدم|اسم مقدم الطلب|اسمك/iu.test(instruction);
  if ((!title && !code && !applicant) || (title && !brief.title) || (code && !codeValue) || (applicant && !name)) return null;
  const parts: Segment[] = [];
  if (title) parts.push({ kind: 'job', field: 'title', text: brief.title });
  if (code) { if (parts.length) parts.push(template('join.space')); parts.push({ kind: 'job', field: 'code', text: codeValue! }); }
  if (applicant) { if (parts.length) parts.push(template('join.space')); parts.push(name!); }
  return parts;
}
