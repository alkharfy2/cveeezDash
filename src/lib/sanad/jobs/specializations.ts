import { normalizeText } from '@/lib/funnel/arabic';
import type { SanadSkillId } from './vocab';
import { SANAD_ROLES, stripContacts, type SanadRoleId } from './roles';

// Arabic attaches «و/ب/ل/ف/ك» and the article: «بالألمانية», «والفرنسي», «للإيطالية» (normalised: «بالالمانيه»).
const AR = (stem: string) => `(?:[وبلفك]?ال|لل|[وبلفك])?${stem}`;
const lang = (en: string, arStems: string) => new RegExp(` (?:${en}|${AR(`(?:${arStems})`)}) `, 'u');
// One pattern per id, matched against space-padded words so Java never matches JavaScript.
const SPECIALIZATIONS: readonly [SanadSkillId, RegExp][] = [
  ['lang_english', lang('english', 'انجليزيه?|انجلش|انجليزي')],
  ['lang_german', lang('german', 'المانيه?')],
  ['lang_french', lang('french', 'فرنسيه?|فرنساويه?')],
  ['lang_italian', lang('italian', 'ايطاليه?')],
  ['lang_spanish', lang('spanish', 'اسبانيه?')],
  ['lang_turkish', lang('turkish', 'تركيه?')],
  ['lang_russian', lang('russian', 'روسيه?')],
  ['lang_portuguese', lang('portuguese', 'برتغاليه?')],
  ['lang_dutch', lang('dutch', 'هولنديه?')],
  ['lang_japanese', lang('japanese', 'يابانيه?')],
  ['lang_chinese', lang('chinese', 'صينيه?')],
  ['java', / (?:java|spring|جافا) /u],
  ['python', / (?:python|django|flask|بايثون) /u],
  ['php', / (?:php|laravel|لارافيل) /u],
  ['dotnet', / (?:dotnet|asp net|دوت نت) /u],
  ['nodejs', / node ?js |^(?=.* node )(?=.* (?:developers?|backend|engineers?) )/],
  ['react', / (?:react|react ?js|nextjs|next js|رياكت) /u],
  ['angular', / angular(?: ?js)? /],
  ['vue', / vue(?: ?js)? /],
  ['flutter', / (?:flutter|فلاتر|فلتر) /u],
  ['kotlin', / kotlin /],
  ['swift', / (?:swift|ios) /],
  // «Go» alone is a word («Go-to-market»): only with a developer/backend/engineer word.
  ['golang', / golang |^(?=.* go (?!to ))(?=.* (?:developers?|backend|engineers?|مطور) )/u],
  ['ruby', / (?:ruby|rails) /],
];
// «German is a plus», «French not required» ask nothing; «German University in Cairo» is an employer's name.
const LANGUAGE_NAMES = 'english|german|french|italian|spanish|turkish|russian|portuguese|dutch|japanese|chinese';
const NOT_ASKED = new RegExp(` (?:${LANGUAGE_NAMES}) (?:language )?(?:is )?(?:a plus|plus|preferred|not required|not a must|`
  + `is an advantage|an advantage|advantage|nice to have|optional) `, 'gu');
const EMPLOYER_NAME = new RegExp(` (?:${LANGUAGE_NAMES}) (?:university|school|schools|international school|hospital|embassy|`
  + `academy|institute|club|bank|chamber) | (?:الجامعه|جامعه|مدرسه|مدارس|المدرسه|مستشفي|المستشفي|السفاره|سفاره) `
  + `(?:ال)?(?:المانيه|فرنسيه|البريطانيه|بريطانيه|الامريكيه|امريكيه|ايطاليه|اسبانيه|روسيه|يابانيه|صينيه) `, 'gu');

const isLanguage = (id: SanadSkillId) => id.startsWith('lang_');
/**
 * The specialisations that gate matching and split vacancy identities for a title classified as `roleId`:
 * a working language other than English for the newer tracks (German vs French call centers), and a programming
 * stack for tech roles (Java vs Python). Never for engineering or accounting — their customers' profiles were
 * extracted before these ids existed, and their vacancy ids must not move — and never English, which a large
 * share of Egyptian posts name in passing («Accountant – Fluent English»).
 */
export function roleSpecializations(title: string, roleId: SanadRoleId | null | undefined): SanadSkillId[] {
  if (!roleId) return [];
  const track = SANAD_ROLES[roleId].track;
  if (track === 'engineering' || track === 'accounting') return [];
  return titleSpecializations(title).filter(id => isLanguage(id) ? id !== 'lang_english' : track === 'tech');
}
/** A customer qualifies when, for each kind the job names (languages, stacks), they have at least one of them:
 * «German Speaking Java Developer» needs German AND Java; «Java/Python Developer» either stack. */
export function hasSpecializations(required: readonly SanadSkillId[], skills: readonly SanadSkillId[]): boolean {
  const kinds = [required.filter(isLanguage), required.filter(id => !isLanguage(id))];
  return kinds.every(kind => !kind.length || kind.some(id => skills.includes(id)));
}
/** Every language/stack id the TITLE names (never the description or a contact address); `roleSpecializations`
 * decides which of them gate. */
export function titleSpecializations(title: string): SanadSkillId[] {
  const words = normalizeText(stripContacts(title))
    .replace(/(^|[^\p{L}\p{N}])(?:\.net|c#)(?![\p{L}\p{N}])/gu, '$1dotnet')
    .replace(/[^\p{L}\p{N}]+/gu, ' ');
  const text = ` ${words} `.replace(/\s+/g, ' ').replace(NOT_ASKED, ' ').replace(EMPLOYER_NAME, ' ');
  return SPECIALIZATIONS.filter(([, pattern]) => pattern.test(text)).map(([id]) => id).sort();
}
/** The title asks for English, by name or by its level («Customer service B1+/B2 Grads»). Order of display only: English never gates. */
export const titleAsksEnglish = (title: string): boolean => titleSpecializations(title).includes('lang_english')
  // «SAP B1» is accounting software.
  || /(?<!\b(?:sap|one)[\s\-–]*)\b[bc][12]\b/iu.test(title);
