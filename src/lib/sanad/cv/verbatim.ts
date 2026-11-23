import { normalizeDigits } from '../../funnel/arabic';
import type { Clause, ClauseLang } from './types';

/** Contact identifiers and text without Arabic/Latin letters carry no language vote. */
export function isLangNeutral(clause: Pick<Clause, 'kind' | 'text'>): boolean {
  return ['email', 'phone', 'link'].includes(clause.kind)
    || !/(?:(?=\p{Script=Arabic})\p{L}|(?=\p{Script=Latin})\p{L})/u.test(clause.text);
}

/** Code detection counts letters; neutral values (phones/dates) use en. */
export function detectClauseLang(text: string): ClauseLang {
  const ar = (text.match(/(?=\p{Script=Arabic})\p{L}/gu) ?? []).length;
  const en = (text.match(/\p{Script=Latin}/gu) ?? []).length;
  return ar > 0 && ar >= en ? 'ar' : 'en';
}
export const collapseText = (text: string): string => text.replace(/\s+/gu, ' ').trim();
export function normalizeVerbatim(text: string): string {
  return normalizeDigits(text.normalize('NFKC')).toLowerCase()
    .replace(/[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/gu, ' ').trim();
}
/** Whole contiguous tokens only; reversed PDF lines never reverse the clause itself. */
export function verbatimChecker(source: string, hasText: boolean, pdfText = ''): (text: string) => boolean | null {
  const candidates = [normalizeVerbatim(source), ...pdfText.split(/\r?\n/)
    .map(line => normalizeVerbatim(line).split(' ').reverse().join(' '))].map(value => ` ${value} `);
  return text => {
    if (!hasText) return null;
    const needle = normalizeVerbatim(text);
    return !!needle && candidates.some(value => value.includes(` ${needle} `));
  };
}
