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
  'greeting.en': { lang: 'en', text: 'Hello,\n' },
  'closing.en': { lang: 'en', text: '\nRegards,\n' },
  'greeting.ar': { lang: 'ar', text: 'تحية طيبة،\n' },
  'closing.ar': { lang: 'ar', text: '\nمع الشكر،\n' },
});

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
