/** Provenance travels with every composed employer-facing string. */
export type AnswerKey = 'notice_period' | 'expected_salary' | 'current_salary';
export type Segment =
  | { kind: 'template'; templateId: string; text: string }
  | { kind: 'clause'; clauseId: string; text: string }
  | { kind: 'job'; field: 'title' | 'employer' | 'subject' | 'code' | 'ref'; text: string }
  | { kind: 'answer'; key: AnswerKey; text: string }
  | { kind: 'derived'; key: 'years'; text: string }
  | { kind: 'model'; text: string; cites: string[] };
export interface ComposedText { segments: Segment[]; text: string }
/** Keys may be translation ids or source clause ids; sourceClauseId is always authoritative. */
export type ApprovedTranslations = Record<string, { text: string; sourceClauseId: string }>;

// English greetings are deliberately neutral words, never candidate facts.
export const TEMPLATE_REGISTRY: Record<string, { lang: 'ar' | 'en'; text: string }> = Object.freeze({
  'join.space': { lang: 'en', text: ' ' },
  'join.line': { lang: 'en', text: '\n' },
  'join.section': { lang: 'en', text: '\n\n' },
  'join.bullet': { lang: 'en', text: ' • ' },
  'greeting.en': { lang: 'en', text: 'Dear Hiring Team,\n' },
  'closing.en': { lang: 'en', text: '\nBest regards,\n' },
  'greeting.ar': { lang: 'ar', text: 'السادة فريق التوظيف المحترمين،\nتحية طيبة وبعد،\n' },
  'closing.ar': { lang: 'ar', text: '\nوتفضلوا بقبول فائق الاحترام،\n' },
  'subject.en': { lang: 'en', text: 'Application for ' },
  'subject.ar': { lang: 'ar', text: 'طلب التقدم لوظيفة ' },
  'apply.en.0': { lang: 'en', text: 'I am applying for the ' },
  'apply.en.1': { lang: 'en', text: 'Please consider my application for the ' },
  'apply.en.2': { lang: 'en', text: 'I would like to apply for the ' },
  'position.en': { lang: 'en', text: ' position' },
  'employer.en': { lang: 'en', text: ' at ' },
  'apply.ar.0': { lang: 'ar', text: 'أتقدم لشغل وظيفة ' },
  'apply.ar.1': { lang: 'ar', text: 'أرجو النظر في طلبي لشغل وظيفة ' },
  'apply.ar.2': { lang: 'ar', text: 'أرغب في التقدم لشغل وظيفة ' },
  'employer.ar': { lang: 'ar', text: ' لدى ' },
  // Article-free on purpose: "I am a {headline}" breaks on vowels ("a Accountant").
  'identity.en': { lang: 'en', text: 'My background: ' },
  'identity.ar': { lang: 'ar', text: 'خلفيتي المهنية: ' },
  'years.en': { lang: 'en', text: ', with ' },
  // Arabic counted nouns change with the number (سنة / سنتان / سنوات); a label avoids the agreement.
  'years.ar': { lang: 'ar', text: '، وسنوات خبرتي: ' },
  'years.end.en': { lang: 'en', text: ' years of experience' },
  'years.end.en.one': { lang: 'en', text: ' year of experience' },
  'skills.en': { lang: 'en', text: 'Key skills: ' },
  'skills.ar': { lang: 'ar', text: 'أبرز مهاراتي: ' },
  'attached.en': { lang: 'en', text: 'Please find my CV attached.' },
  'attached.ar': { lang: 'ar', text: 'مرفق سيرتي الذاتية للاطلاع.' },
  'notice.en': { lang: 'en', text: 'Notice period: ' },
  'notice.ar': { lang: 'ar', text: 'فترة الإخطار: ' },
  'expected.en': { lang: 'en', text: 'Expected salary: ' },
  'expected.ar': { lang: 'ar', text: 'الراتب المتوقع: ' },
  'current.en': { lang: 'en', text: 'Current salary: ' },
  'current.ar': { lang: 'ar', text: 'الراتب الحالي: ' },
  'code.en': { lang: 'en', text: 'Application code: ' },
  'code.ar': { lang: 'ar', text: 'رمز التقديم: ' },
  'punct.end': { lang: 'en', text: '.\n' },
  'punct.comma': { lang: 'en', text: ', ' },
  'punct.comma.ar': { lang: 'ar', text: '، ' },
});

export function template(templateId: string): Segment {
  const entry = TEMPLATE_REGISTRY[templateId];
  if (!entry) throw new Error('Unknown template');
  return { kind: 'template', templateId, text: entry.text };
}
export function composed(segments: Segment[]): ComposedText {
  return { segments, text: segments.map(s => s.text).join('') };
}
export const wordCount = (text: string): number => text.trim().split(/\s+/u).filter(Boolean).length;

/** No inferred currency, units, rounding or answer translation. Missing values cannot compose. */
export function formatAnswer(_key: AnswerKey, value: string | undefined): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing answer');
  return value.normalize('NFKC').replace(/\s+/gu, ' ').trim();
}
export function formatYears(years: number | null): string {
  if (years === null || !Number.isFinite(years) || years < 0) throw new Error('Missing years');
  return String(years);
}

export function approvedText(id: string, source: string, translations?: ApprovedTranslations): string {
  const entries = Object.values(translations ?? {}).filter(t => t.sourceClauseId === id);
  if (entries.length > 1 && new Set(entries.map(t => t.text)).size > 1) throw new Error('Ambiguous translation');
  return entries[0]?.text ?? source;
}
