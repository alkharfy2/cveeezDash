import { normalizeDigits } from '../../funnel/arabic';
import { extractSkills, extractCertificateMentions } from '../jobs/requirements-extract';
import { scanEmails } from '../jobs/verify';
import { normalizeVerbatim } from './verbatim';
import type { ClauseKind } from './types';

export const INVISIBLES = /[\p{Default_Ignorable_Code_Point}\u061c\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/u;
export const scanText = (text: string): string => text.normalize('NFKC').replace(new RegExp(INVISIBLES.source, 'gu'), '');
/** Intentionally small. No skills, credentials, seniority or degree terms belong here.
 * Neutral Latin function words are the sole exception to the broad Latin claim rule. */
export const NEUTRAL_WORDS = Object.freeze([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'at', 'for', 'from', 'by', 'as', 'with', 'without',
  'i', 'we', 'you', 'he', 'she', 'it', 'they', 'my', 'our', 'your', 'their', 'this', 'that', 'these', 'those',
  'is', 'am', 'are', 'was', 'were', 'be', 'been', 'have', 'has', 'had',
  'experienced', 'worked', 'responsible', 'skilled', 'handled', 'including',
  'hello', 'dear', 'regards', 'thank', 'thanks', 'sincerely',
  'في', 'من', 'على', 'الى', 'عن', 'مع', 'و', 'او', 'ان', 'انا', 'نحن', 'هو', 'هي', 'هم', 'هذا', 'هذه',
  'كان', 'كانت', 'عملت', 'لدي', 'ذو', 'ذات', 'بما', 'يشمل', 'تحية', 'طيبة', 'الشكر',
]);
const neutralForm = (word: string) => word.normalize('NFKC').toLowerCase()
  .replace(/[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0640]/g, '');
const neutral = new Set(NEUTRAL_WORDS.map(neutralForm));
export const isAcronym = (word: string): boolean => /^\p{Lu}{2,}$/u.test(word) && /^\p{Script=Latin}+$/u.test(word);
export const isNeutralWord = (word: string): boolean => !isAcronym(word) && neutral.has(neutralForm(word));
export function hasNegation(text: string): boolean {
  const normalized = normalizeVerbatim(text);
  return /n['’]t\b/iu.test(text) || normalized.split(' ')
    .some(w => ['no', 'not', 'never', 'without', 'none', 'cannot', 'لا', 'لم', 'لن', 'ليس', 'ليست', 'بدون', 'غير', 'عدم', 'مش', 'مو', 'مفيش'].includes(w))
    // Relative «ما» is not negative. Match explicit auxiliaries and Egyptian ما…ش instead.
    || /(?:^|\s)ما\s+(?:عندي|عندنا|عنده|عندها|لدي|لدينا|لديه|لديها|في|كنت|كان|كانت|كنا|عدت|عاد|عملت|اشتغلت|استخدمت|اتقن|امتلك)(?=\s|$)/u.test(normalized)
    || /(?:^|\s)ما\s*\p{Script=Arabic}+ش(?=\s|$)/u.test(normalized);
}
export type ClaimKind = 'date' | 'number' | 'email' | 'phone' | 'url' | 'skill' | 'cert' | 'degree' | 'seniority' | 'latin';
export interface ClaimToken { token: string; kind: ClaimKind; start: number; end: number }
const degrees = new Set(normalizeVerbatim('bachelor bachelors bsc master masters msc mba phd diploma بكالوريوس ليسانس ماجستير دكتوراه دبلوم').split(' '));
// Single words only: "team leader" is caught by "leader"; "team" alone is not a seniority claim.
const seniority = new Set(normalizeVerbatim('senior lead leader head chief principal manager director supervisor مدير رئيس كبير أول مشرف قائد مسؤول مسئول').split(' '));

/** Conservative light stemming; never apply it to contact identifiers or numbers. */
export function wordForms(word: string): Set<string> {
  const w = normalizeVerbatim(word), forms = new Set([w]);
  if (/^[a-z]+$/.test(w)) {
    for (const suffix of ['s', 'es', 'ed', 'ing']) if (w.endsWith(suffix) && w.length - suffix.length >= 3) {
      const base = w.slice(0, -suffix.length); forms.add(base);
      if (suffix === 'ed' || suffix === 'ing') {
        forms.add(`${base}e`);
        if (/(.)\1$/.test(base)) forms.add(base.slice(0, -1));
      }
    }
  } else if (/^\p{Script=Arabic}+$/u.test(w)) {
    // Prefixes can stack (وبالمحاسبين); preserve the original at every step.
    for (let depth = 0; depth < 4; depth++) for (const base of [...forms]) {
      if (/^[وبلف]/u.test(base) && base.length > 3) forms.add(base.slice(1));
      if (base.startsWith('ال') && base.length > 4) forms.add(base.slice(2));
    }
    for (const stem of [...forms]) for (const suffix of ['ات', 'ين', 'ون', 'ه'])
      if (stem.endsWith(suffix) && stem.length - suffix.length >= 3) forms.add(stem.slice(0, -suffix.length));
  }
  return forms;
}
export function wordsCovered(word: string, source: string): boolean {
  if (isAcronym(word)) return contentWords(source).includes(word);
  const forms = wordForms(word);
  return normalizeVerbatim(source).split(' ').some(w => [...wordForms(w)].some(f => forms.has(f)));
}
const titleKinds: ClauseKind[] = ['headline', 'exp_title', 'edu_degree', 'edu_field', 'cert_name', 'course_name', 'activity_name'];
const protectedWord = (word: string) => [...wordForms(word)].some(w => degrees.has(w) || seniority.has(w));
export function modelWordCovered(word: string, source: string, kind?: ClauseKind): boolean {
  if (isAcronym(word) && !contentWords(source).includes(word)) return false;
  if (protectedWord(word)) return (kind === undefined || titleKinds.includes(kind))
    && normalizeVerbatim(source).split(' ').includes(normalizeVerbatim(word));
  return wordsCovered(word, source);
}
export const contentWords = (text: string): string[] => scanText(text).match(/\p{L}[\p{L}\p{M}]*/gu) ?? [];
export function foreignLetters(text: string): boolean {
  return [...scanText(text)].some(c => /\p{L}/u.test(c) && !/\p{Script=Arabic}|\p{Script=Latin}/u.test(c));
}

/** Offsets refer to scanText(input). Vocab aliases stay owned by requirements-extract.
 * Minimal token windows localise each hit, including multiword aliases; an unlocalisable
 * contextual hit is conservatively attached to the whole string. */
export function scanClaimTokens(input: string): ClaimToken[] {
  const text = scanText(input), digits = normalizeDigits(text), out: ClaimToken[] = [];
  const add = (token: string, kind: ClaimKind, start: number, end: number) => out.push({ token, kind, start, end });
  const regex = (re: RegExp, kind: ClaimKind) => {
    for (const m of digits.matchAll(re)) {
      const start = m.index!, end = start + m[0].length;
      if (['number', 'phone'].includes(kind) && out.some(c => c.kind === 'date' && start < c.end && end > c.start)) continue;
      add(m[0], kind, start, end);
    }
  };
  regex(/(?<![\p{L}\p{N}])(?:\d{4}[/.-]\d{1,2}(?:[/.-]\d{1,2})?|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}[/.-]\d{4})(?!\d)/gu, 'date');
  regex(/(?:(?<![\p{L}\p{N}])[-−])?(?:[$€£]|(?:EGP|USD|EUR|SAR|AED)\s*)?\d+(?:[.,٫٬]\d+)*(?:\s*[-–—]\s*\d+(?:[.,٫٬]\d+)*)?(?:\s*[%٪]|\s*(?:EGP|USD|EUR|SAR|AED|جنيه|ريال|دولار)\b)?/giu, 'number');
  const emailScan = scanEmails(digits);
  for (const token of [...emailScan.emails, ...emailScan.malformed]) {
    let at = digits.toLowerCase().indexOf(token.toLowerCase());
    while (at >= 0) { add(token, 'email', at, at + token.length); at = digits.toLowerCase().indexOf(token.toLowerCase(), at + token.length); }
  }
  regex(/\+?\d(?:[\d \t().-]*\d)/gu, 'phone');
  // Phone regex can also match short numbers; only >=8 digits represent phone claims.
  for (let i = out.length - 1; i >= 0; i--) if (out[i].kind === 'phone' && out[i].token.replace(/\D/g, '').length < 8) out.splice(i, 1);
  regex(/(?:https?:\/\/|www\.)[^\s<>]+|(?<![\p{L}\p{N}_])(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,}(?:[/:?#][^\s<>]*)?/giu, 'url');
  for (const m of text.matchAll(/\p{L}[\p{L}\p{M}]*/gu)) {
    const w = normalizeVerbatim(m[0]), forms = wordForms(w), start = m.index!, end = start + m[0].length;
    if ([...forms].some(f => degrees.has(f))) add(w, 'degree', start, end);
    if ([...forms].some(f => seniority.has(f))) add(w, 'seniority', start, end);
    if (/^\p{Script=Latin}{2,}$/u.test(m[0]) && !isNeutralWord(m[0])) add(m[0], 'latin', start, end);
  }
  // Dotted abbreviations are degrees too (the Latin scanner separately catches their pieces).
  regex(/\b(?:B\.?Sc\.?|M\.?Sc\.?|Ph\.?D\.?)\b/giu, 'degree');
  const tokens = [...text.matchAll(/[\p{L}\p{N}]+/gu)].map(m => ({
    // Match the extractor's Arabic-to-Latin boundary while retaining scanText offsets.
    start: m.index! + (/^[وفبلك](?=\p{Script=Latin})/u.test(m[0]) ? 1 : 0),
    end: m.index! + m[0].length,
  }));
  for (const [kind, extract] of [['skill', extractSkills], ['cert', extractCertificateMentions]] as const) {
    const ids = new Set<string>(extract(text));
    if (!ids.size) continue;
    const found = new Set<string>();
    for (let i = 0; i < tokens.length; i++) {
      let prior = new Set<string>();
      for (let j = i; j < Math.min(tokens.length, i + 8); j++) {
        const start = tokens[i].start, end = tokens[j].end;
        const hits = new Set<string>(extract(text.slice(start, end)));
        for (const id of hits) if (ids.has(id) && !prior.has(id)) { add(id, kind, start, end); found.add(id); }
        prior = hits;
      }
    }
    for (const id of ids) if (!found.has(id)) add(id, kind, 0, text.length);
  }
  return out.filter(c => !['skill', 'cert'].includes(c.kind) || !out.some(other => other !== c
    && other.kind === c.kind && other.token === c.token && other.start >= c.start && other.end <= c.end
    && (other.start > c.start || other.end < c.end)));
}
function claimKey(c: ClaimToken): string {
  if (c.kind === 'date') return normalizeDigits(c.token).replace(/[/.-]/g, '/');
  if (c.kind === 'phone') return normalizeDigits(c.token).replace(/\D/g, '');
  if (['number', 'email', 'url'].includes(c.kind)) return normalizeDigits(c.token.normalize('NFKC')).toLowerCase().replace(/\s+/gu, '');
  return normalizeVerbatim(c.token);
}
export function claimCovered(claim: ClaimToken, source: string, scanned: ClaimToken[], kind?: ClauseKind): boolean {
  if (claim.kind === 'latin') return wordsCovered(claim.token, source);
  const titleClaim = ['degree', 'seniority'].includes(claim.kind);
  if (titleClaim && kind !== undefined && !titleKinds.includes(kind)) return false;
  return scanned.some(c => c.kind === claim.kind && (claimKey(c) === claimKey(claim)
    || (titleClaim && kind === undefined && wordsCovered(claim.token, c.token))));
}
