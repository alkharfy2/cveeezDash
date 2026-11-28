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

const subjectReferences = new Set(['job title', 'position title', 'position name', 'اسم الوظيفة', 'المسمى الوظيفي',
  'code', 'job code', 'application code', 'reference', 'reference number', 'ref', 'كود', 'رمز', 'مرجع', 'رقم الوظيفة', 'رقم الإعلان',
  'your name', 'applicant name', "applicant's name", 'اسم المتقدم', 'اسم مقدم الطلب', 'اسمك'].map(normalizeVerbatim));
/** Strip presentation labels/quotes while preserving punctuation inside the literal subject. */
export function literalSubject(instruction: string): string | null {
  const unquote = (s: string) => s.trim().replace(/^["'“«]|["'”»]$/gu, '').trim();
  const clean = (s: string) => {
    const value = unquote(unquote(s).replace(/^(?:subject(?: line)?|العنوان|الموضوع)\s*[:：]\s*/iu, ''));
    return subjectReferences.has(normalizeVerbatim(value)) ? null : value;
  };
  const outerQuoted = /^["'“«].*["'”»]$/u.test(instruction.trim());
  const raw = unquote(instruction);
  const labelled = /^(?:subject(?: line)?|العنوان|الموضوع)\s*[:：]\s*(.+)$/iu.exec(raw);
  if (labelled) return clean(labelled[1]);
  if (outerQuoted) return clean(raw);
  const quoted = /["'“«]([^"'”»]+)["'”»]|(\[[^\]]+\])/u.exec(raw);
  if (quoted) return clean(quoted[1] ?? quoted[2]);
  const asSubject = /^(?:please\s+)?(?:use(?: exactly)?|put|write)\s+(.+?)\s+as (?:the )?subject(?: line)?[.!]?$/iu.exec(raw);
  if (asSubject && !/job title|position (?:title|name)|name|code|reference|ref\b/iu.test(asSubject[1])) return clean(asSubject[1]);
  return null;
}
export function subjectSegments(brief: JobBrief, name: Segment | null): Segment[] | null {
  const instruction = brief.subjectInstruction;
  if (!instruction) return [template(`subject.${brief.language === 'ar' ? 'ar' : 'en'}`), { kind: 'job', field: 'title', text: brief.title }];
  const literal = literalSubject(instruction);
  if (literal) return [{ kind: 'job', field: 'subject', text: literal }];
  const title = /job title|position (?:title|name)|اسم الوظيفة|اسم الوظيفه|المسمى الوظيفي/iu.test(instruction);
  const code = /\b(?:code|reference|ref)\b|كود|رمز|مرجع|رقم\s+(?:الوظيفة|الإعلان)/iu.test(instruction);
  const applicant = /(?:applicant(?:['’]s)?|your)\s+name|اسم المتقدم|اسم مقدم الطلب|اسمك/iu.test(instruction);
  const codeValue = brief.requestedFields.find(f => f.kind === 'code' && f.value)?.value;
  if ((!title && !code && !applicant) || (title && !brief.title) || (code && !codeValue) || (applicant && !name)) return null;
  const parts: Segment[] = [];
  if (title) parts.push({ kind: 'job', field: 'title', text: brief.title });
  if (code) { if (parts.length) parts.push(template('join.space')); parts.push({ kind: 'job', field: 'code', text: codeValue! }); }
  if (applicant) { if (parts.length) parts.push(template('join.space')); parts.push(name!); }
  return parts;
}
