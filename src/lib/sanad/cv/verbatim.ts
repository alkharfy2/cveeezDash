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
export const VERBATIM_FAILURE_CODES = ['not_in_source', 'identifier_mismatch', 'field_boundary',
  'grouping_window', 'conflicting_row', 'anchor_unverified', 'truncated_clause', 'unknown_reason'] as const;
export const VERBATIM_RECOVERY_CODES = ['only_visual_order', 'reversed_word_order', 'line_wrap',
  'adjacent_fields', 'grouping_extended'] as const;
export type VerbatimReason = typeof VERBATIM_FAILURE_CODES[number] | typeof VERBATIM_RECOVERY_CODES[number];
/** Ephemeral clause-id/code pairs. Never added to persisted master clauses or their hash. */
export type VerbatimDiagnostics = Record<string, VerbatimReason[]>;
export interface VerbatimEvidence { verbatim: boolean | null; reasons: VerbatimReason[] }

/** Invert Arabic visual runs, preserving entire Latin/number runs (including identifiers).
 * Fold presentation forms and remove combining marks BEFORE reversing their base letters.
 * This is a PDF-only alternative, never a permutation search over source tokens. */
function arabicPdfLine(line: string, letters: boolean): string {
  const raw = normalizeDigits(line.normalize('NFKC')).replace(/[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0640]/g, '');
  const runs = raw.match(/\p{Script=Arabic}+|[^\p{Script=Arabic}]+/gu) ?? [];
  return runs.reverse().map(run => /\p{Script=Arabic}/u.test(run)
    ? letters ? [...run].reverse().join('') : run
    : run.replace(/^(\s*)([\s\S]*?)(\s*)$/u, '$3$2$1')).join('');
}

/** A collapsed PDF column separator may follow a complete title/degree. Only known sibling
 * fields can finish that row; the title still needs its original left field boundary. */
function adjacentFieldMatch(source: string, text: string, kind: ClauseKind, companions: readonly string[]): boolean {
  if (kind !== 'exp_title' && kind !== 'edu_degree') return false;
  const extend = (phrase: string, rest: readonly string[]): boolean => rest.some((field, i) => {
    const joined = `${phrase} ${field}`;
    return wholeFieldMatch(source, joined, kind) || extend(joined, rest.filter((_, j) => j !== i));
  });
  return extend(text, [...new Set(companions.filter(s => s.trim()))].slice(0, 3));
}

/** Whole contiguous tokens only, including across physical line wraps. */
export function verbatimMatcher(source: string, hasText: boolean, pdfText = '') {
  const variants: { text: string; recovery?: VerbatimReason; normalized: string; identifiers: Set<string> }[] = [];
  const add = (text: string, recovery?: VerbatimReason) => variants.push({ text, recovery,
    normalized: ` ${normalizeVerbatim(text)} `, identifiers: new Set(identifierTokens(text)) });
  add(source);
  if (pdfText) {
    add(pdfText.split(/\r?\n/u).map(line => arabicPdfLine(line, false)).join('\n'), 'reversed_word_order');
    add(pdfText.split(/\r?\n/u).map(line => arabicPdfLine(line, true)).join('\n'), 'only_visual_order');
  }
  return (text: string, kind?: ClauseKind, companions: readonly string[] = []): VerbatimEvidence => {
    if (!hasText) return { verbatim: null, reasons: [] };
    const needle = normalizeVerbatim(text), identifiers = identifierTokens(text);
    const arabic = /(?=\p{Script=Arabic})\p{L}/u.test(text);
    let foundTokens = false, foundIdentifiers = false;
    for (const variant of variants) {
      if (variant.recovery && !arabic) continue;
      if (!needle || !variant.normalized.includes(` ${needle} `)) continue;
      foundTokens = true;
      if (identifiers.some(token => !variant.identifiers.has(token))) continue;
      foundIdentifiers = true;
      const whole = !kind || !wholeFieldKinds.includes(kind) || wholeFieldMatch(variant.text, text, kind);
      if (!whole && (!kind || !adjacentFieldMatch(variant.text, text, kind, companions))) continue;
      const reasons: VerbatimReason[] = variant.recovery ? [variant.recovery] : [];
      if (!whole) reasons.push('adjacent_fields');
      if (!variant.text.split(/\r?\n/u).some(line => ` ${normalizeVerbatim(line)} `.includes(` ${needle} `))) reasons.push('line_wrap');
      return { verbatim: true, reasons };
    }
    return { verbatim: false, reasons: [!foundTokens ? 'not_in_source' : !foundIdentifiers ? 'identifier_mismatch' : 'field_boundary'] };
  };
}
export function verbatimChecker(source: string, hasText: boolean, pdfText = ''): (text: string, kind?: ClauseKind) => boolean | null {
  const match = verbatimMatcher(source, hasText, pdfText);
  return (text, kind) => match(text, kind).verbatim;
}
