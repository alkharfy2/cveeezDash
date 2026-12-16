import { normalizeDigits } from '../../funnel/arabic';
import type { Clause, ClauseLang, ClauseKind } from './types';
import { popplerLineReadings } from './pdf-poppler-match';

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
/** Provenance-only view: invisible controls have no glyph or word boundary.
 * Keep the shared normalizer unchanged: PDF output gates use control boundaries. */
const visibleText = (text: string): string => text.normalize('NFKC').replace(/\p{Cf}/gu, '')
  .replace(/[\u2010-\u2015\u2212]/gu, '-');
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
function wholeFieldMatch(source: string, text: string, kind: ClauseKind, occurrence?: number): boolean {
  const raw = visibleText(source);
  const words = [...raw.matchAll(/[\p{L}\p{N}\p{M}\u0640]+/gu)].filter(m => normalizeVerbatim(m[0]));
  const literal = visibleText(text).trim(), target = normalizeVerbatim(literal).split(' ');
  const prefix = literal.match(/^[^\p{L}\p{N}\p{M}]+/u)?.[0] ?? '';
  const suffix = literal.match(/[^\p{L}\p{N}\p{M}]+$/u)?.[0] ?? '';
  return words.some((word, i) => {
    if (occurrence !== undefined && word.index !== occurrence) return false;
    if (!target.every((token, j) => words[i + j] && normalizeVerbatim(words[i + j][0]) === token)) return false;
    const last = words[i + target.length - 1];
    const start = word.index! - prefix.length, end = last.index! + last[0].length;
    const before = raw.slice(0, start), after = raw.slice(end + suffix.length);
    // A status can precede a credential or occupy the next physical line. Only
    // qualifier-only neighbouring lines belong to this field across a wrap.
    const qualifierLine = (line: string) => {
      const value = normalizeVerbatim(line);
      return qualifiers.some(q => value === q || value.startsWith(`${q} `));
    };
    const following = after.split(/\r?\n/u), preceding = before.split(/\r?\n/u);
    const context = [following[0], preceding.at(-1)?.split(/[|;،]/u).at(-1),
      ...(!following[0].trim() && qualifierLine(following[1] ?? '') ? [following[1]] : []),
      ...(!preceding.at(-1)?.trim() && qualifierLine(preceding.at(-2) ?? '') ? [preceding.at(-2)] : [])];
    const restOfLine = ` ${normalizeVerbatim(context.join(' '))} `;
    const clauseText = ` ${normalizeVerbatim(text)} `;
    if (qualifiedKinds.includes(kind) && qualifiers.some(q => restOfLine.includes(` ${q} `) && !clauseText.includes(` ${q} `))) return false;
    return start >= 0 && raw.slice(start, word.index!) === prefix && raw.slice(end, end + suffix.length) === suffix
      && beforeField.test(raw.slice(0, start)) && afterField.test(raw.slice(end + suffix.length));
  });
}
/** Preserve punctuation in identifiers; a terminal prose full stop is not part of an identifier. */
function identifierTokens(text: string): string[] {
  return (normalizeDigits(visibleText(text)).toLowerCase().match(/[\p{L}\p{N}+#@./_-]+/gu) ?? [])
    .map(token => token.replace(/\.$/u, ''))
    .filter(token => /[\p{L}\p{N}]/u.test(token) && /[+#@./_-]/u.test(token));
}
/** Occurrence-local evidence, including punctuation attached to the first/last word. */
function tokenOccurrences(source: string, text: string, kind?: ClauseKind): { start: number; end: number; identifiers: string[] }[] {
  const words = [...source.matchAll(/[\p{L}\p{N}\p{M}\u0640]+/gu)].filter(m => normalizeVerbatim(m[0]));
  const target = normalizeVerbatim(visibleText(text)).split(' ');
  return words.flatMap((word, i) => {
    if (!target.every((token, j) => words[i + j] && normalizeVerbatim(words[i + j][0]) === token)) return [];
    const last = words[i + target.length - 1];
    let start = word.index!, end = last.index! + last[0].length;
    const edge = kind && wholeFieldKinds.includes(kind) ? /[+#@./_]/u : /[+#@./_\-]/u;
    const identifier = /[\p{L}\p{N}\p{M}+#@./_\-]/u;
    if (start > 0 && edge.test(source[start - 1])) {
      while (start > 0 && identifier.test(source[start - 1])) start--;
    }
    if (end < source.length && edge.test(source[end])) {
      while (end < source.length && identifier.test(source[end])) end++;
    }
    return [{ start: word.index!, end: last.index! + last[0].length, identifiers: identifierTokens(source.slice(start, end)) }];
  });
}
export const VERBATIM_FAILURE_CODES = ['not_in_source', 'identifier_mismatch', 'field_boundary',
  'grouping_window', 'conflicting_row', 'anchor_unverified', 'truncated_clause', 'unknown_reason'] as const;
export const VERBATIM_RECOVERY_CODES = ['only_visual_order', 'reversed_word_order', 'line_wrap',
  'adjacent_fields', 'grouping_extended', 'poppler_reading'] as const;
export type VerbatimReason = typeof VERBATIM_FAILURE_CODES[number] | typeof VERBATIM_RECOVERY_CODES[number];
/** Ephemeral clause-id/code pairs. Never added to persisted master clauses or their hash. */
export type VerbatimDiagnostics = Record<string, VerbatimReason[]>;
export interface VerbatimEvidence { verbatim: boolean | null; reasons: VerbatimReason[] }

/** Invert Arabic visual runs, preserving entire Latin/number runs (including identifiers).
 * Fold presentation forms and remove combining marks BEFORE reversing their base letters.
 * This is a PDF-only alternative, never a permutation search over source tokens. */
function arabicPdfLine(line: string, letters: boolean): string {
  const raw = normalizeDigits(visibleText(line)).replace(/[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0640]/g, '');
  const runs = raw.match(/\p{Script=Arabic}+|[^\p{Script=Arabic}]+/gu) ?? [];
  return runs.reverse().map(run => /\p{Script=Arabic}/u.test(run)
    ? letters ? [...run].reverse().join('') : run
    : run.replace(/^(\s*)([\s\S]*?)(\s*)$/u, '$3$2$1')).join('');
}

/** A collapsed PDF column separator may follow a complete title/degree. Only known sibling
 * fields can finish that row; the title still needs its original left field boundary. */
function adjacentFieldMatch(source: string, text: string, kind: ClauseKind, companions: readonly string[], occurrence: number,
  poppler = false): boolean {
  if (kind === 'language_level') return companions.some(name => {
    const joined = `${name} ${text}`;
    return tokenOccurrences(source, joined).some(hit => wholeFieldMatch(source, joined, kind, hit.start)
      && normalizeVerbatim(source.slice(hit.start, occurrence)) === normalizeVerbatim(visibleText(name)));
  });
  if (kind !== 'exp_title' && kind !== 'edu_degree' && kind !== 'activity_name') return false;
  if (kind === 'activity_name' && !poppler) return false;
  const extend = (phrase: string, rest: readonly string[]): boolean => rest.some((field, i) => {
    const joined = `${phrase} ${field}`;
    return wholeFieldMatch(source, joined, kind, occurrence)
      || (kind === 'exp_title' && wholeFieldMatch(source, `${phrase} at ${field}`, kind, occurrence))
      || (kind === 'activity_name' && (wholeFieldMatch(source, `${phrase} في ${field}`, kind, occurrence)
        || extend(`${phrase} في ${field}`, rest.filter((_, j) => j !== i))))
      || extend(joined, rest.filter((_, j) => j !== i));
  });
  return extend(text, [...new Set(companions.filter(s => s.trim()))].slice(0, 3));
}

/** Whole contiguous tokens only, including across physical line wraps. */
export function verbatimMatcher(source: string, hasText: boolean, pdfText = '', popplerText = '') {
  const variants: { text: string; recovery?: VerbatimReason; normalized: string; range?: [number, number] }[] = [];
  const add = (text: string, recovery?: VerbatimReason) => variants.push({ text: visibleText(text), recovery,
    normalized: ` ${normalizeVerbatim(visibleText(text))} ` });
  // Intake appends the independent engine as a separate source. Do not apply
  // pdf.js's letter reversal to it or join a clause across engine boundaries.
  const primary = (value: string) => popplerText && value.endsWith(popplerText)
    ? value.slice(0, -popplerText.length).replace(/\n$/u, '') : value;
  add(primary(source));
  const primaryPdf = primary(pdfText);
  if (primaryPdf) {
    add(primaryPdf.split(/\r?\n/u).map(line => arabicPdfLine(line, false)).join('\n'), 'reversed_word_order');
    add(primaryPdf.split(/\r?\n/u).map(line => arabicPdfLine(line, true)).join('\n'), 'only_visual_order');
  }
  const popplerLines = popplerText ? popplerText.split(/\r?\n|\f/u).map(popplerLineReadings) : [];
  const wrap = (left: string, right: string) => !!left.trim() && !!right.trim()
    && !/[.!?؟;؛:·|]\s*$/u.test(left) && !/^\s*[•·|]/u.test(right);
  /** Prefix-pruned traversal of adjacent source-line readings, never clause
   * permutations. Wraps must consume the complete suffix/prefix; blank lines,
   * sentence endings and list/field separators cannot be jumped. */
  function* popplerCandidates(needle: string): Generator<typeof variants[number]> {
    const targetWords = needle.split(' ');
    const candidate = (start: number, end: number, lines: string[]) => {
      const before = visibleText(popplerLines[start - 1]?.[0] ?? '');
      const body = visibleText(lines.join('\n'));
      const text = `${before}\n${body}\n${visibleText(popplerLines[end + 1]?.[0] ?? '')}`;
      return { text, recovery: 'poppler_reading' as const, normalized: ` ${normalizeVerbatim(text)} `,
        range: [before.length + 1, before.length + 1 + body.length] as [number, number] };
    };
    function* continueAt(start: number, at: number, prefix: string, lines: string[]): Generator<typeof variants[number]> {
      if (at >= popplerLines.length) return;
      for (const reading of popplerLines[at]) {
        if (!wrap(lines.at(-1)!, reading)) continue;
        const joined = `${prefix} ${normalizeVerbatim(reading)}`;
        if (` ${joined} `.startsWith(` ${needle} `)) yield candidate(start, at, [...lines, reading]);
        else if (needle.startsWith(`${joined} `)) yield* continueAt(start, at + 1, joined, [...lines, reading]);
      }
    }
    for (let at = 0; at < popplerLines.length; at++) for (const reading of popplerLines[at]) {
      const normalized = normalizeVerbatim(reading);
      if (` ${normalized} `.includes(` ${needle} `)) yield candidate(at, at, [reading]);
      const words = normalized.split(' ');
      // Only a suffix shorter than the clause can continue on the next line.
      // Bound work by clause length even for a very large extracted line.
      for (let i = Math.max(0, words.length - targetWords.length + 1); i < words.length; i++) {
        if (words[i] !== targetWords[0]) continue;
        const suffix = words.slice(i).join(' ');
        if (suffix && needle.startsWith(`${suffix} `)) yield* continueAt(at, at + 1, suffix, [reading]);
      }
    }
  }
  return (text: string, kind?: ClauseKind, companions: readonly string[] = []): VerbatimEvidence => {
    if (!hasText) return { verbatim: null, reasons: [] };
    const needle = normalizeVerbatim(visibleText(text)), identifiers = identifierTokens(text);
    const arabic = /(?=\p{Script=Arabic})\p{L}/u.test(text);
    let foundTokens = false, foundIdentifiers = false;
    for (const variant of (function* () { yield* variants; if (needle) yield* popplerCandidates(needle); })()) {
      if (variant.recovery && variant.recovery !== 'poppler_reading' && !arabic) continue;
      if (!needle || !variant.normalized.includes(` ${needle} `)) continue;
      foundTokens = true;
      for (const hit of tokenOccurrences(variant.text, text, kind)) {
        if (variant.range && (hit.start < variant.range[0] || hit.end > variant.range[1])) continue;
        // Keep pdf.js-alone behavior unchanged. With a second engine present,
        // neither source may stitch complete sentences or jump blank lines.
        const crossed = variant.text.slice(hit.start, hit.end).split(/\r?\n|\f/u);
        if (popplerText && crossed.some((line, i) => i > 0 && !wrap(crossed[i - 1], line))) continue;
        if (JSON.stringify(hit.identifiers) !== JSON.stringify(identifiers)) continue;
        foundIdentifiers = true;
        const whole = !kind || !wholeFieldKinds.includes(kind) || wholeFieldMatch(variant.text, text, kind, hit.start);
        if (!whole && (!kind || !adjacentFieldMatch(variant.text, text, kind, companions, hit.start,
          variant.recovery === 'poppler_reading'))) continue;
        const reasons: VerbatimReason[] = variant.recovery ? [variant.recovery] : [];
        if (!whole) reasons.push('adjacent_fields');
        if (!variant.text.split(/\r?\n/u).some(line => ` ${normalizeVerbatim(line)} `.includes(` ${needle} `))) reasons.push('line_wrap');
        return { verbatim: true, reasons };
      }
    }
    return { verbatim: false, reasons: [!foundTokens ? 'not_in_source' : !foundIdentifiers ? 'identifier_mismatch' : 'field_boundary'] };
  };
}
/** The conjunction «و» is written attached to the next word («عربي وإنجليزي», «AutoCAD وRevit»). A reading with it
 * separated lets that word match as a field of its own; callers check it beside the literal source, never instead. */
export const separateAttachedWaw = (text: string): string => text.replace(/(^|[\s(«"'،,:;؛])و(?=[\p{Script=Arabic}A-Za-z])/gu, '$1و ');
export function verbatimChecker(source: string, hasText: boolean, pdfText = '', popplerText = ''): (text: string, kind?: ClauseKind) => boolean | null {
  const match = verbatimMatcher(source, hasText, pdfText, popplerText);
  return (text, kind) => match(text, kind).verbatim;
}
