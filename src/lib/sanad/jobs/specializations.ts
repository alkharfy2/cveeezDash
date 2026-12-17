import { normalizeText } from '@/lib/funnel/arabic';
import type { SanadSkillId } from './vocab';
import { SANAD_ROLES, type SanadRoleId } from './roles';

// One pattern per id, matched against space-padded words so Java never matches JavaScript.
const SPECIALIZATIONS: readonly [SanadSkillId, RegExp][] = [
  ['lang_english', / (?:english|(?:ال)?(?:انجليزيه?|انجلش)) /u],
  ['lang_german', / (?:german|(?:ال)?المانيه?) /u],
  ['lang_french', / (?:french|(?:ال)?(?:فرنسيه?|فرنساويه?)) /u],
  ['lang_italian', / (?:italian|(?:ال)?ايطاليه?) /u],
  ['lang_spanish', / (?:spanish|(?:ال)?اسبانيه?) /u],
  ['lang_turkish', / (?:turkish|(?:ال)?تركيه?) /u],
  ['lang_russian', / (?:russian|(?:ال)?روسيه?) /u],
  ['lang_portuguese', / (?:portuguese|(?:ال)?برتغاليه?) /u],
  ['lang_dutch', / (?:dutch|(?:ال)?هولنديه?) /u],
  ['lang_japanese', / (?:japanese|(?:ال)?يابانيه?) /u],
  ['lang_chinese', / (?:chinese|(?:ال)?صينيه?) /u],
  ['java', / (?:java|spring|جافا) /u],
  ['python', / (?:python|django|flask|بايثون) /u],
  ['php', / (?:php|laravel) /],
  ['dotnet', / (?:dotnet|asp net) /],
  ['nodejs', / node ?js |^(?=.* node )(?=.* developers? )/],
  ['react', / react /],
  ['angular', / angular /],
  ['vue', / vue /],
  ['flutter', / flutter /],
  ['kotlin', / kotlin /],
  ['swift', / (?:swift|ios) /],
  ['golang', / (?:golang|go developers?) /],
  ['ruby', / (?:ruby|rails) /],
];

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
  return titleSpecializations(title).filter(id => id.startsWith('lang_') ? id !== 'lang_english' : track === 'tech');
}
/** Every language/stack id the TITLE names (never the description); `roleSpecializations` decides which gate. */
export function titleSpecializations(title: string): SanadSkillId[] {
  const words = normalizeText(title)
    .replace(/(^|[^\p{L}\p{N}])(?:\.net|c#)(?![\p{L}\p{N}])/gu, '$1dotnet')
    .replace(/[^\p{L}\p{N}]+/gu, ' ');
  const text = ' ' + words + ' ';
  return SPECIALIZATIONS.filter(([, pattern]) => pattern.test(text)).map(([id]) => id).sort();
}
