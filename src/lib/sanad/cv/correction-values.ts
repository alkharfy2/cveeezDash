import { resolvePlace } from '../jobs/places';
import type { ClauseKind, ClauseLang } from './types';
import { collapseText, normalizeVerbatim } from './verbatim';

/** Conservative bilingual pairs from jobs/places.ts. Its alias groups also contain DIFFERENT
 * districts, so resolvePlace's shared governorate is never evidence of a translation pair.
 * Keep only explicit, unambiguous pairs; unknown names must be supplied by the customer. */
const places: readonly (readonly [string, string])[] = [
  ['القاهره', 'Cairo'], ['الجيزه', 'Giza'], ['القليوبيه', 'Qalyubia'], ['الاسكندريه', 'Alexandria'],
  ['الشرقيه', 'Sharqia'], ['السويس', 'Suez'], ['الاسماعيليه', 'Ismailia'], ['بورسعيد', 'Port Said'],
  ['الدقهليه', 'Dakahlia'], ['الغربيه', 'Gharbia'], ['المنوفيه', 'Monufia'], ['البحيره', 'Beheira'],
  ['البحر الاحمر', 'Red Sea'], ['جنوب سينا', 'South Sinai'], ['دمياط', 'Damietta'],
  ['كفر الشيخ', 'Kafr El Sheikh'], ['الفيوم', 'Fayoum'], ['بني سويف', 'Beni Suef'], ['المنيا', 'Minya'],
  ['اسيوط', 'Assiut'], ['سوهاج', 'Sohag'], ['قنا', 'Qena'], ['الاقصر', 'Luxor'], ['اسوان', 'Aswan'],
  ['مطروح', 'Matrouh'], ['الوادي الجديد', 'New Valley'], ['شمال سينا', 'North Sinai'],
  ['القاهره الجديده', 'New Cairo'], ['مدينه نصر', 'Nasr City'], ['مصر الجديده', 'Heliopolis'],
  ['المعادي', 'Maadi'], ['حلوان', 'Helwan'], ['المقطم', 'Mokattam'], ['الشروق', 'El Shorouk'],
  ['مدينه بدر', 'Badr City'], ['مدينتي', 'Madinaty'], ['الرحاب', 'Rehab'],
  ['العاصمه الاداريه الجديده', 'New Administrative Capital'], ['وسط البلد', 'Downtown'],
  ['الزمالك', 'Zamalek'], ['جاردن سيتي', 'Garden City'], ['6 اكتوبر', '6th of October'],
  ['الشيخ زايد', 'Sheikh Zayed'], ['القريه الذكيه', 'Smart Village'], ['الدقي', 'Dokki'],
  ['الهرم', 'Haram'], ['امبابه', 'Imbaba'], ['ابو رواش', 'Abu Rawash'], ['العبور', 'Obour'],
  ['شبرا الخيمه', 'Shubra El Kheima'], ['بنها', 'Benha'], ['سموحه', 'Smouha'],
  ['برج العرب', 'Borg El Arab'], ['العاشر من رمضان', '10th of Ramadan'], ['الزقازيق', 'Zagazig'],
  ['العين السخنه', 'Ain Sokhna'], ['المنصوره', 'Mansoura'], ['طنطا', 'Tanta'],
  ['مدينه السادات', 'Sadat City'], ['الغردقه', 'Hurghada'], ['شرم الشيخ', 'Sharm El Sheikh'],
  ['مرسي مطروح', 'Marsa Matrouh'], ['العلمين الجديده', 'New Alamein'], ['العلمين', 'Alamein'],
  ['الخارجه', 'Kharga'], ['العريش', 'Arish'],
];

/** Arabic slots may include Latin tools; any Arabic wording needs clarification in an English slot. */
export function otherScript(text: string, lang: ClauseLang): boolean {
  const ar = /(?=\p{Script=Arabic})\p{L}/u.test(text), en = /(?=\p{Script=Latin})\p{L}/u.test(text);
  return lang === 'en' ? ar : en && !ar;
}

const LATIN_NAME_KINDS = new Set<ClauseKind>(['skill', 'cert_name', 'course_name', 'course_provider', 'activity_name',
  'activity_organization', 'exp_company', 'edu_institution', 'project_name', 'link', 'email', 'language_name']);

/** Names/tools may be supplied literally in Latin on an Arabic CV; prose still needs the slot's language. */
export function correctionLanguageMismatch(text: string, lang: ClauseLang, kind: ClauseKind): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  const latinName = lang === 'ar' && LATIN_NAME_KINDS.has(kind) && letters.length > 0
    && letters.every(letter => /\p{Script=Latin}/u.test(letter));
  return !latinName && otherScript(text, lang);
}

function duration(text: string, lang: ClauseLang): string | null {
  if (!/^[\p{L}\p{N}\p{M}\s\u0640]+$/u.test(text)) return null;
  const value = normalizeVerbatim(text);
  const ar = value.match(/^(?:(\d+) )?(سنه|سنتين|سنتان|سنين|سنوات|شهر|شهرين|شهران|شهور|اشهر)$/u);
  const en = value.match(/^(\d+) (years?|months?)$/u);
  const match = ar ?? en;
  if (!match) return null;
  const unit = match[2], months = /^(?:شهر|شهرين|شهران|شهور|اشهر|months?)$/u.test(unit);
  if (ar && !ar[1] && !/^(?:سنه|سنتين|سنتان|شهر|شهرين|شهران)$/u.test(unit)) return null;
  const n = match[1] ? Number(match[1]) : /^(?:سنتين|سنتان|شهرين|شهران)$/u.test(unit) ? 2 : 1;
  if (!Number.isSafeInteger(n) || n < 0) return null;
  // Egyptian Arabic also uses singular units after a number; a dual must agree with it.
  if (ar && ar[1] && /^(?:سنتين|سنتان|شهرين|شهران)$/u.test(unit) && n !== 2) return null;
  if (lang === 'en') return `${n} ${months ? 'month' : 'year'}${n === 1 ? '' : 's'}`;
  if (n === 1) return months ? 'شهر' : 'سنة';
  if (n === 2) return months ? 'شهرين' : 'سنتين';
  return `${n} ${n >= 3 && n <= 10 ? months ? 'شهور' : 'سنوات' : months ? 'شهر' : 'سنة'}`;
}

/** Whole values only. No prose, prefixes, guessed spellings, or model translations. */
export function convertCorrectionValue(text: string, lang: ClauseLang): string | null {
  const time = duration(text, lang);
  if (time) return time;
  const parts = collapseText(text).split(/[,،]/u).map(x => x.trim());
  if (!parts.length || parts.length > 2 || parts.some(x => !x || !/^[\p{L}\p{N}\p{M}\s\u0640]+$/u.test(x))) return null;
  const mapped = parts.map(part => places.find(pair => pair.some(name => normalizeVerbatim(name) === normalizeVerbatim(part))));
  if (mapped.some(x => !x)) return null;
  // A second component must be the actual governorate, not another arbitrary district.
  if (parts.length === 2) {
    const first = resolvePlace(parts[0]), second = resolvePlace(parts[1]);
    if (!first.governorate || first.governorate !== second.governorate
      || !places.slice(0, 27).includes(mapped[1]!)) return null;
  }
  return mapped.map(pair => pair![lang === 'ar' ? 0 : 1]).join(lang === 'ar' ? '، ' : ', ');
}

/** The original value must pass the existing verbatim check. Only its EXACT fixed conversion
 * is admitted as derived text; this does not relax verbatimChecker for extraction or translation. */
export function convertedValueChecker(source: string, lang: ClauseLang, check: (text: string) => boolean | null):
  (text: string) => boolean {
  const converted = check(source) === true ? convertCorrectionValue(source, lang) : null;
  return text => converted !== null && text === converted;
}

/** Normalized token matching with original offsets. Hyphenated words remain indivisible:
 * "Four years" must not match the tail of "Twenty-Four years". */
export function replaceCorrectionOccurrences(text: string, oldText: string, replacement: string): string {
  const target = normalizeVerbatim(oldText).split(' ');
  const words = [...text.matchAll(/[\p{L}\p{N}\p{M}\u0640]+/gu)].filter(m => normalizeVerbatim(m[0]));
  const spans: { start: number; end: number }[] = [];
  for (let i = 0; i + target.length <= words.length; i++) {
    if (!target.every((token, j) => normalizeVerbatim(words[i + j][0]) === token)) continue;
    const start = words[i].index!, last = words[i + target.length - 1], end = last.index! + last[0].length;
    if (/[\p{L}\p{N}][\-‐‑–—]$/u.test(text.slice(0, start)) || /^[\-‐‑–—][\p{L}\p{N}]/u.test(text.slice(end))) continue;
    spans.push({ start, end }); i += target.length - 1;
  }
  for (const span of spans.reverse()) text = text.slice(0, span.start) + replacement + text.slice(span.end);
  return text;
}
