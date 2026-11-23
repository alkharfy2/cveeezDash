import type { OnboardingAnswers, NoticePeriod } from '../funnel/types';
import type { MasterAnswers } from './store';
import type { JobBrief } from './job-brief';
import { formatAnswer, template, type AnswerKey, type Segment } from './segments';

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
