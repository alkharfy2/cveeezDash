import { normalizeDigits } from '@/lib/funnel/arabic';
import { deobfuscateEmails } from '../jobs/deobfuscate';
import { scanEmails } from '../jobs/verify';

const EMAIL_RUN = /[^\s<>"'«»،;:()[\]{}|]+@[^\s<>"'«»،;:()[\]{}|]+\.[^\s<>"'«»،;:()[\]{}|]+/gu;
// Two-label hosts use known suffixes, preserving abbreviations such as B.Sc and Sr.Accountant.
// Three or more valid lower-case ASCII labels also count as a host, including previously unseen suffixes;
// matched case-sensitively so dotted titles such as «Sr.Civil.Engineer» or «B.Sc.Hons» survive.
const TLDS = 'company|careers|online|global|group|email|jobs|info|site|tech|work|page|link|biz|com|net|org|gov|edu'
  + '|app|dev|xyz|pro|io|co|me|ly|ai|eg|sa|ae|qa|kw|bh|om|jo|lb|ma|tn|uk|us|de|fr|in|pk|tv|cc|gl|gd|to|ws'
  + '|finance|financial|capital|fund|money|bank|insurance|agency|solutions|consulting|services|digital|studio|design|media|cloud'
  + '|systems|network|academy|center|works|team|energy|engineering|construction|build|homes|house|legal|law|health|care|clinic'
  + '|education|school|college|university|travel|store|shop|market|express|international|world|today|news|life|live|plus|top|vip|art|africa|arab';
const MULTILABEL_HOST = /(?<![\p{L}\p{N}_@.-])(?:[a-z0-9-]{1,63}\.){2,}[a-z]{2,24}(?![\p{L}\p{N}_-]|\.[a-z0-9-])(?:[/?#][^\s<>"'«»،|]*)?/gu;
const WEB_URL = /https?:\/\/[^\s<>"'«»،|]+|www\.[^\s<>"'«»،|]+/giu;
const BARE_HOST = new RegExp(`(?<![\\p{L}\\p{N}_@-])`
  + `(?:[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]*[\\p{L}\\p{N}])?\\.)+(?:${TLDS})(?![\\p{L}\\p{N}])(?:[/?#][^\\s<>"'«»،|]*)?`, 'giu');
// Review round 2, S2#20: a lower-case single-dot host needs no known suffix when it carries a path («atlas.ca/apply»)
// or ends in a two-letter country code («acme.ca»). Case-sensitive with a two-character first label, so dotted
// titles («B.Sc», «Sr.Accountant», «e.g») survive; «.js» is a script suffix, not a country.
const SINGLE_DOT_HOST = /(?<![\p{L}\p{N}_@.-])[a-z0-9][a-z0-9-]*[a-z0-9]\.(?:(?!js(?![a-z]))[a-z]{2}(?![\p{L}\p{N}_-]|\.[a-z0-9])|[a-z]{2,24}(?=[/?#]))(?:[/?#][^\s<>"'«»،|]*)?/gu;
// S2#20: dash and space variants fold to «-» and « » (one code unit each, so offsets still cut the original text).
const DASH_OR_SPACE = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D\u00A0\u2000-\u200A\u202F\u205F\u3000]/gu;
const HANDLE = /@[\p{L}\p{N}_]+/gu;
// Dates are a deliberate exception: a standalone ISO date is not a telephone number.
const DATE_SOURCE = String.raw`\d{4}(?:-\d{2}-\d{2}|/(?:0[1-9]|1[0-2])/(?:0[1-9]|[12]\d|3[01]))`;
const IS_DATE = new RegExp(`^${DATE_SOURCE}$`);
const DATE_OR_PHONE = new RegExp(String.raw`(?<![\d/-])${DATE_SOURCE}(?![\d/-])|\+?\(?\d(?:[\d\s.()/_,،-]*\d)?\)?`, 'g');
const MESSENGER = /(?:واتساب|واتس|تليجرام|telegram|whatsapp)\s*\+?\(?\d[\d\s.()\/_,،\-]*/gi;

/** One detector path for both removal and the final payload check. */
function removeContacts(text: string): { text: string; found: boolean } {
  let out = deobfuscateEmails(text).text;
  let found = false;
  const remove = (pattern: RegExp): void => {
    out = out.replace(pattern, () => { found = true; return ''; });
  };
  for (const email of scanEmails(out).emails) {
    remove(new RegExp(email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'));
  }
  remove(EMAIL_RUN);
  remove(WEB_URL);
  remove(MULTILABEL_HOST);
  remove(BARE_HOST);
  remove(SINGLE_DOT_HOST);
  remove(HANDLE);

  // Digit folding is length-preserving: use its offsets to cut the ORIGINAL text, never rewrite titles.
  const folded = normalizeDigits(out).replace(DASH_OR_SPACE, (c) => /\s/u.test(c) ? ' ' : '-');
  const spans: { start: number; end: number }[] = [];
  for (const match of folded.matchAll(MESSENGER)) {
    spans.push({ start: match.index!, end: match.index! + match[0].trimEnd().length });
  }
  for (const match of folded.matchAll(DATE_OR_PHONE)) {
    if (IS_DATE.test(match[0])) continue;
    if ((match[0].match(/\d/g)?.length ?? 0) >= 7) {
      spans.push({ start: match.index!, end: match.index! + match[0].length });
    }
  }
  // Merge overlapping messenger/phone spans before slicing.
  let cursor = 0;
  let kept = '';
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    kept += out.slice(cursor, Math.max(cursor, span.start));
    cursor = Math.max(cursor, span.end);
    found = true;
  }
  return { text: kept + out.slice(cursor), found };
}

export function scrubContacts(text: string): string {
  return removeContacts(text).text.replace(/\s{2,}/g, ' ').trim()
    .replace(/^[\s|:،\-–—]+|[\s|:،\-–—]+$/g, '').trim();
}

/** Formatting cleanup alone does not count as a contact. */
export function containsContact(text: string): boolean {
  return removeContacts(text).found;
}

/** Scrub before truncating so a cut cannot expose a fragment of a contact. */
export function previewDisplayText(text: string, max: number): string {
  return scrubContacts(text).slice(0, max).trimEnd();
}
export const PREVIEW_DISPLAY_LIMITS = { title: 140, employer: 100, place: 60, reason: 80, contact: 500, message: 3500 } as const;
