/**
 * «مواهب سند»: people who agreed that their file goes to hiring companies. Pure and client-safe: the page filters
 * the loaded list in the browser (no read per filter), and the server uses the same rules.
 */
import type { NoticePeriod } from '../funnel/types';
import type { Governorate } from '../jobs/places';
import type { SanadRoleId } from '../jobs/roles';
import type { SanadCertificateId, SanadSkillId } from '../jobs/vocab';
import type { MilitaryStatus } from '../match/types';
import { CERTIFICATE_LABEL_AR, GOVERNORATE_LABEL_AR, ROLE_LABEL_AR, SKILL_LABEL } from '../match/reasons';
import { SANAD_TRACK_LABEL_AR, type SanadTrack } from '../tracks';

export interface TalentRow {
  id: string;
  /** null: a field Sanad does not search. A company may still want them. */
  track: SanadTrack | null;
  roleIds: SanadRoleId[];
  years: number | null;
  governorate: Governorate | null;
  cityText: string | null;
  militaryStatus: MilitaryStatus | null;
  certificates: SanadCertificateId[];
  skills: SanadSkillId[];
  education: string[];
  languages: string[];
  summaryAr: string;
  salaryFloorEgp: number | null;
  noticePeriod: NoticePeriod | null;
  /** They read their card and said it is right. */
  confirmed: boolean;
  consentAtMs: number;
  lastSeenAtMs: number;
  gatewayConversationId: string | null;
  sharedWith: { company: string; atMs: number }[];
}

export const MILITARY_LABEL_AR: Record<MilitaryStatus, string> = {
  completed: 'أدى الخدمة', exempted: 'معفى', temporary_exemption: 'إعفاء مؤقت', postponed: 'مؤجل', not_applicable: 'غير مطلوب',
};
export const NOTICE_LABEL_AR: Record<NoticePeriod, string> = {
  immediate: 'فورًا', two_weeks: 'خلال أسبوعين', one_month: 'خلال شهر', more: 'أكتر من شهر',
};
const NOTICE_ORDER: readonly NoticePeriod[] = ['immediate', 'two_weeks', 'one_month', 'more'];

export interface TalentFilters {
  text: string;
  track: SanadTrack | 'other' | '';
  roleId: SanadRoleId | '';
  governorates: Governorate[];
  minYears: number | null;
  maxYears: number | null;
  certificate: SanadCertificateId | '';
  /** Every chosen skill is needed. */
  skills: SanadSkillId[];
  military: MilitaryStatus | '';
  /** Can start no later than this. */
  notice: NoticePeriod | '';
  /** What the company pays: people who ask for more are left out. */
  salaryEgp: number | null;
  seenWithinDays: number | null;
  confirmedOnly: boolean;
  notSharedOnly: boolean;
  /** People whose years, city, salary … are unknown stay in the list instead of failing that filter. */
  includeUnknown: boolean;
}
export const NO_FILTERS: TalentFilters = {
  text: '', track: '', roleId: '', governorates: [], minYears: null, maxYears: null, certificate: '', skills: [], military: '',
  notice: '', salaryEgp: null, seenWithinDays: null, confirmedOnly: false, notSharedOnly: false, includeUnknown: false,
};

const fold = (text: string): string => text.toLowerCase().normalize('NFKC').replace(/[\u064B-\u0652\u0640]/gu, '')
  .replace(/[أإآ]/gu, 'ا').replace(/ى/gu, 'ي').replace(/ة/gu, 'ه').replace(/\s+/gu, ' ').trim();
const searchable = (row: TalentRow): string => fold([
  row.summaryAr, row.cityText, row.track && SANAD_TRACK_LABEL_AR[row.track], row.governorate && GOVERNORATE_LABEL_AR[row.governorate],
  ...row.roleIds.map(id => ROLE_LABEL_AR[id]), ...row.skills.map(id => SKILL_LABEL[id]), ...row.certificates.map(id => CERTIFICATE_LABEL_AR[id]),
  ...row.education, ...row.languages,
].filter(Boolean).join(' '));

export function matchesTalent(row: TalentRow, f: TalentFilters, nowMs: number): boolean {
  const known = <T>(value: T | null, test: (value: T) => boolean): boolean => value === null ? f.includeUnknown : test(value);
  if (f.track && (f.track === 'other' ? row.track !== null : row.track !== f.track)) return false;
  if (f.roleId && !row.roleIds.includes(f.roleId)) return false;
  if (f.governorates.length && !known(row.governorate, id => f.governorates.includes(id))) return false;
  if (f.minYears !== null && !known(row.years, years => years >= f.minYears!)) return false;
  if (f.maxYears !== null && !known(row.years, years => years <= f.maxYears!)) return false;
  if (f.certificate && !row.certificates.includes(f.certificate)) return false;
  if (f.skills.some(id => !row.skills.includes(id))) return false;
  if (f.military && !known(row.militaryStatus, status => status === f.military)) return false;
  if (f.notice && !known(row.noticePeriod, period => NOTICE_ORDER.indexOf(period) <= NOTICE_ORDER.indexOf(f.notice as NoticePeriod))) return false;
  if (f.salaryEgp !== null && !known(row.salaryFloorEgp, floor => floor <= f.salaryEgp!)) return false;
  if (f.seenWithinDays !== null && nowMs - row.lastSeenAtMs > f.seenWithinDays * 86_400_000) return false;
  if (f.confirmedOnly && !row.confirmed) return false;
  if (f.notSharedOnly && row.sharedWith.length) return false;
  const words = fold(f.text).split(' ').filter(Boolean);
  if (!words.length) return true;
  const text = searchable(row);
  return words.every(word => text.includes(word));
}

export const yearsAr = (years: number | null): string => years === null ? 'الخبرة مش معروفة'
  : years < 1 ? 'أقل من سنة' : years < 2 ? 'سنة' : years < 3 ? 'سنتين' : `${Math.floor(years)} ${years < 11 ? 'سنين' : 'سنة'}`;

/** What anybody on cveeez.net may see. Lists only: the free-text summary, education and city can name a person or an employer. */
export interface TalentCard {
  id: string; field: string; track: string; roles: string[]; experience: string; governorate: string | null; governorateId: string | null;
  skills: string[]; certificates: string[];
}
const experienceBand = (years: number | null): string => years === null ? 'مش محددة' : years < 1 ? 'أقل من سنة' : years < 3 ? 'من سنة لـ 3 سنين'
  : years < 6 ? 'من 3 لـ 6 سنين' : years < 11 ? 'من 6 لـ 10 سنين' : 'أكتر من 10 سنين';
export function talentCard(row: TalentRow, id: string): TalentCard | null {
  if (!row.track || !row.confirmed || !row.roleIds.length) return null;
  return {
    id, field: SANAD_TRACK_LABEL_AR[row.track], track: row.track, roles: row.roleIds.slice(0, 2).map(role => ROLE_LABEL_AR[role]),
    experience: experienceBand(row.years), governorate: row.governorate && GOVERNORATE_LABEL_AR[row.governorate], governorateId: row.governorate,
    skills: row.skills.slice(0, 6).map(skill => SKILL_LABEL[skill]), certificates: row.certificates.slice(0, 4).map(c => CERTIFICATE_LABEL_AR[c]),
  };
}
