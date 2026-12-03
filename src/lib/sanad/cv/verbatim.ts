import { normalizeDigits } from '../../funnel/arabic';
import type { Clause, ClauseLang, ClauseKind } from './types';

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
const wholeFieldKinds: ClauseKind[] = ['headline', 'exp_title', 'edu_degree', 'cert_name', 'course_name', 'activity_name', 'language_level'];
const qualifiedKinds: ClauseKind[] = ['headline', 'exp_title', 'edu_degree', 'cert_name', 'course_name', 'activity_name'];
const qualifiers = ['in progress', 'ongoing', 'expected', 'candidate', 'pending', 'studying', 'pursuing',
  'incomplete', 'not completed', 'part', 'level', 'جاري', 'جارى', 'قيد', 'متوقع', 'حاليا', 'حالياً',
  'تحت الدراسة', 'لم يكتمل', 'مستوى', 'جزء'].map(normalizeVerbatim);
const beforeField = /(?:^|[\r\n|,،;:–—\-•()[\]\t]| {2,}) *$/u;
const afterField = /^ *(?:$|[\r\n|,،;:–—\-•()[\]\t]| {2,})/u;
function wholeFieldMatch(source: string, text: string, kind: ClauseKind): boolean {
  const raw = source.normalize('NFKC');
  const words = [...raw.matchAll(/[\p{L}\p{N}\p{M}\u0640]+/gu)].filter(m => normalizeVerbatim(m[0]));
  const literal = text.normalize('NFKC').trim(), target = normalizeVerbatim(text).split(' ');
  const prefix = literal.match(/^[^\p{L}\p{N}\p{M}]+/u)?.[0] ?? '';
  const suffix = literal.match(/[^\p{L}\p{N}\p{M}]+$/u)?.[0] ?? '';
  return words.some((word, i) => {
    if (!target.every((token, j) => words[i + j] && normalizeVerbatim(words[i + j][0]) === token)) return false;
    const last = words[i + target.length - 1];
    const start = word.index! - prefix.length, end = last.index! + last[0].length;
    const restOfLine = ` ${normalizeVerbatim(raw.slice(end + suffix.length).split(/[\r\n]/u)[0])} `;
    const clauseText = ` ${normalizeVerbatim(text)} `;
    if (qualifiedKinds.includes(kind) && qualifiers.some(q => restOfLine.includes(` ${q} `) && !clauseText.includes(` ${q} `))) return false;
    return start >= 0 && raw.slice(start, word.index!) === prefix && raw.slice(end, end + suffix.length) === suffix
      && beforeField.test(raw.slice(0, start)) && afterField.test(raw.slice(end + suffix.length));
  });
}
/** Preserve punctuation in identifiers; a terminal prose full stop is not part of an identifier. */
function identifierTokens(text: string): string[] {
  return (text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}+#@./_-]+/gu) ?? [])
    .map(token => token.replace(/\.$/u, ''))
    .filter(token => /[\p{L}\p{N}]/u.test(token) && /[+#@./_-]/u.test(token));
}
/** Whole contiguous tokens only; reversed PDF lines are available only to Arabic clauses. */
export function verbatimChecker(source: string, hasText: boolean, pdfText = ''): (text: string, kind?: ClauseKind) => boolean | null {
  const forward = ` ${normalizeVerbatim(source)} `;
  const reversed = pdfText.split(/\r?\n/).map(line => normalizeVerbatim(line).split(' ').reverse().join(' '));
  const sourceIdentifiers = new Set(identifierTokens(source));
  return (text, kind) => {
    if (!hasText) return null;
    const needle = normalizeVerbatim(text);
    if (!needle || identifierTokens(text).some(token => !sourceIdentifiers.has(token))) return false;
    const arabic = /(?=\p{Script=Arabic})\p{L}/u.test(text);
    if (kind && wholeFieldKinds.includes(kind)) return wholeFieldMatch(source, text, kind)
      || (arabic && pdfText.split(/\r?\n/).some(line => wholeFieldMatch(line.split(/\s+/u).reverse().join(' '), text, kind)));
    return forward.includes(` ${needle} `) || (arabic && reversed.some(value => ` ${value} `.includes(` ${needle} `)));
  };
}
