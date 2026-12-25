import { createHash } from 'node:crypto';
import { normalizeText } from '@/lib/funnel/arabic';
import { DEFAULT_EG_HOLIDAYS, judgeFreshness } from '../jobs/dates';
import { domainOf, domainWithin, FREE_MAIL_DOMAINS, PUBLISHER_DOMAINS } from '../jobs/checks';
import { normalizeCompany, normalizeKeyText } from '../jobs/fingerprint';
import { HIRING_CLIENT, hostOf } from '../jobs/normalize';
import { placeMatches } from '../jobs/places';
import { SANAD_CERTIFICATE_IDS } from '../jobs/vocab';
import { displayJobTitle, isJobDigest, isReservedPost, RARE_LANGUAGE_RE, titleIsSentence, titleSeniority } from '../jobs/roles';
import type { MatchPolicy } from './policy';
import type { Question, RequirementCheck, RequirementsResult, SanadMatchJob, SanadMatchProfile } from './types';
import { hasSpecializations, titleAsksEnglish } from '../jobs/specializations';
import { titleGender } from './post-identity';

export interface MatchContext { nowMs: number; policy: MatchPolicy; holidays?: ReadonlySet<string> }

/** Stable across extraction order and Arabic spelling variants. */
export function certificateQuestionKey(ids: readonly string[]): string {
  return `certificate:${SANAD_CERTIFICATE_IDS.filter((id) => ids.includes(id)).join('|')}`;
}
export function otherQuestionKey(field: string, text: string): string {
  return `req:${createHash('sha256').update(`${field}\n${normalizeText(text)}`).digest('hex').slice(0, 12)}`;
}

// Use the same article/legal-form normalization as employer keys for generic tokens too.
const GENERIC_EMPLOYER_WORDS = new Set([
  'contracting', 'construction', 'engineering', 'consulting', 'consultants', 'consultancy',
  'trading', 'industries', 'industrial', 'investment', 'investments', 'development',
  'developments', 'developers', 'real', 'estate', 'properties', 'services', 'solutions',
  'systems', 'technology', 'technologies', 'tech', 'international', 'global', 'egypt',
  'egyptian', 'misr', 'middle', 'east',
  'مصر', 'مصريه', 'المصريه', 'مقاولات', 'للمقاولات', 'هندسيه', 'للهندسه', 'استشارات',
  'للاستشارات', 'استشاريه', 'تجاره', 'للتجاره', 'صناعات', 'للصناعات', 'صناعيه', 'استثمار',
  'للاستثمار', 'تطوير', 'للتطوير', 'عقارات', 'عقاريه', 'خدمات', 'حلول', 'نظم', 'تكنولوجيا',
  'دوليه', 'العالميه', 'الشرق', 'الاوسط',
].map((word) => normalizeCompany(word).key ?? normalizeText(word)));

// Deliberately conservative exclusion: a shorter whole phrase with a non-generic token
// also excludes longer names ("Acme" excludes "Acme Trading"). This is not unordered token matching.
function employerMatches(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.replace(/\s/g, '').length >= 2
    && short.split(' ').some((token) => !GENERIC_EMPLOYER_WORDS.has(token))
    && ` ${long} `.includes(` ${short} `);
}

const INTERN_TITLE_RE = / (?:intern|interns|internship|trainee|trainees|traineeship|متدرب|متدربه|تحت التدريب) /u;
const titleWords = (title: string) => ` ${normalizeText(title).replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim()} `;
/** A plain internship: an intern word, and nothing in the title, band or minimum years says the role is senior. */
export function isInternshipFor(title: string, seniority: string, minYears: number | null | undefined): boolean {
  return INTERN_TITLE_RE.test(titleWords(title)) && titleSeniority(title) !== 'senior'
    && seniority !== 'mid_3_5' && seniority !== 'senior_5_plus' && !(minYears != null && minYears >= 3);
}
const JUNIOR_TITLE_RE = / (?:junior|jr|entry level|fresh|fresher|fresh graduates?|جونيور|حديث التخرج|حديثي التخرج|مبتدئ|مبتدي|مبتدئين|مبتديين) /u;
/** «Junior Store Keeper» was the first suggestion for people with 23 to 38 years, right before the offer (campaign 2026-12-22, 12 of 57 lists).
 * «Assistant» is no junior word here: executive assistants have decades behind them. Nor is «Graduates Only»: that asks for a degree. */
export function isJuniorTitle(title: string, minYears: number | null | undefined): boolean {
  return JUNIOR_TITLE_RE.test(titleWords(title)) && titleSeniority(title) !== 'senior' && !(minYears != null && minYears >= 3);
}
// Workplace only, never a market or a brand: a title SEGMENT (after - | , ( or /) made only of place words.
// «Account Executive-Miami/South Florida» → abroad; «Florida Blue Account», «Chicago Chicken Maadi» → not.
const ABROAD_PLACES = new Set(['miami', 'florida', 'toronto', 'vancouver', 'berlin', 'munich', 'amsterdam', 'chicago', 'texas',
  'new', 'york', 'los', 'angeles', 'california', 'london', 'usa']);
const ABROAD_ANCHORS = new Set(['miami', 'florida', 'toronto', 'vancouver', 'berlin', 'munich', 'amsterdam', 'chicago', 'texas', 'york', 'angeles', 'california', 'london']);
const PLACE_FILLERS = new Set(['south', 'north', 'east', 'west', 'central', 'greater', 'area', 'us', 'fl', 'ny', 'ca', 'tx', 'onsite', 'on', 'site', 'hybrid', 'remote']);
export function titleNamesAbroad(title: string): boolean {
  const segments = title.toLowerCase().split(/[-–—|,(/)]+/u).slice(1);
  return segments.some((segment) => {
    const words = segment.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
    return words.some((w) => ABROAD_ANCHORS.has(w)) && words.every((w) => ABROAD_PLACES.has(w) || PLACE_FILLERS.has(w));
  });
}
export function evaluateRequirements(
  profile: SanadMatchProfile, job: SanadMatchJob, { nowMs, policy, holidays }: MatchContext,
): RequirementsResult {
  const checks: RequirementCheck[] = [];
  const add = (id: string, status: RequirementCheck['status'], code: string,
    question?: Question, detail?: RequirementCheck['detail']): void => {
    checks.push({ id, status, code, ...(question ? { question } : {}), ...(detail ? { detail } : {}) });
  };
  const ask = (key: string): Question => ({ key, kind: 'profile' });
  const req = job.requirements;
  const expired = judgeFreshness(job.earliestMs, nowMs, holidays ?? new Set(DEFAULT_EG_HOLIDAYS), job.validThroughMs).expired;
  add('job_open', !job.eligible || expired ? 'fail' : 'pass',
    !job.eligible ? 'job_closed' : expired ? 'job_expired' : 'open');
  add('requirements_known', req === null ? 'unknown' : 'pass', req === null ? 'not_extracted' : 'extracted');

  const roleIndex = job.roleId === null ? -1 : profile.roleIds.indexOf(job.roleId);
  add('role', roleIndex < 0 ? 'fail' : 'pass', job.roleId === null ? 'role_unclassified'
    : roleIndex < 0 ? 'role_mismatch' : roleIndex === 0 ? 'role_primary' : 'role_secondary');

  if (job.specializations.length) {
    // Each kind the title names (a language, a stack) needs one of its ids: «German Speaking Java Developer» = both.
    const matched = hasSpecializations(job.specializations, profile.skills);
    add('specialization', matched ? 'pass' : 'fail', matched ? 'specialization_match' : 'specialization_missing');
  }

  // Campaign 2026-12-21: «Account Executive-Miami/South Florida» was stored with the source's Egyptian city and shown
  // to an Alexandria customer. A foreign workplace named in the title wins over the source's location.
  if (job.place.nonEgypt || titleNamesAbroad(job.title)) add('location', 'fail', 'location_abroad');
  else if (job.place.conflict) add('location', 'fail', 'location_conflict');
  else if (job.place.governorate === null && job.place.metro === null && !job.place.governorates?.length) add('location', 'unknown', 'location_unknown');
  else if (profile.city.governorate === null && profile.city.metro === null) {
    add('location', 'unknown', 'profile_city_unknown', ask('city'));
  } else if (placeMatches({ ...profile.city, restrictToGovernorate: profile.restrictToGovernorate }, { ...job.place, matched: [] })) {
    add('location', 'pass', profile.city.governorate !== null && (job.place.governorate === profile.city.governorate || job.place.governorates?.includes(profile.city.governorate))
      ? 'same_governorate' : 'same_metro');
  } else add('location', 'fail', 'other_area');

  // Campaign 2026-12-21 (preview quality): a body sentence stored as the title («We're looking for a creative…»,
  // «Mastery of professional graphic design…») is not a usable vacancy title; a plain internship is never offered to
  // someone with five or more years («Administrative Assistant Intern» shown to 17–20-year candidates).
  if (titleIsSentence(displayJobTitle(job.title)) || isJobDigest(job.title)) add('title', 'fail', 'title_is_sentence');
  // Campaign 2026-12-22: «(Disability Hiring)» came first, with the free link, and «Greek Speaking» went to three customers.
  else if (isReservedPost(job.title)) add('title', 'fail', 'reserved_post');
  else if (RARE_LANGUAGE_RE.test(job.title) || profile.avoidEnglish && titleAsksEnglish(job.title)) add('title', 'fail', 'language_not_covered');
  if (profile.years !== null && profile.years >= 5 && isInternshipFor(job.title, job.seniority, req?.minYears)) {
    add('seniority', 'fail', 'internship_for_experienced');
  } else if (profile.years !== null && profile.years >= 8 && isJuniorTitle(job.title, req?.minYears)) {
    add('seniority', 'fail', 'junior_for_experienced');
  }

  if (req !== null) {
    if (req.conflicts.includes('residency')) add('residency', 'unknown', 'conflicting_requirement');
    else if (req.residency === null) add('residency', 'pass', 'not_required');
    else {
      const expected = req.residency.governorate ?? req.residency.metro;
      const metro = profile.city.metro ?? (profile.city.governorate === 'cairo' || profile.city.governorate === 'giza'
        ? 'greater_cairo' : profile.city.governorate === 'alexandria' ? 'alexandria' : null);
      const actual = req.residency.governorate !== null ? profile.city.governorate : metro;
      if (actual === null) add('residency', 'unknown', 'profile_city_unknown', ask('city'));
      else add('residency', actual === expected ? 'pass' : 'fail', actual === expected ? 'residency_ok' : 'residency_mismatch');
    }

    if (req.conflicts.includes('gender')) add('gender', 'unknown', 'conflicting_requirement');
    // «عاملة نظافة» says it in the title alone: it never goes to a man, and nobody is asked about it.
    else if (req.gender === null && profile.gender === 'male' && titleGender(job.title) === 'female') add('gender', 'fail', 'gender_mismatch');
    else if (req.gender === null) add('gender', 'pass', 'not_required');
    else if (profile.gender === null) add('gender', 'unknown', 'profile_gender_unknown', ask('gender'));
    else add('gender', profile.gender === req.gender ? 'pass' : 'fail', profile.gender === req.gender ? 'gender_ok' : 'gender_mismatch');

    if (!req.militaryRequired) add('military', 'pass', 'not_required');
    else if (profile.gender === 'female') add('military', 'pass', 'not_applicable');
    else if (profile.militaryStatus === null) add('military', 'unknown', 'profile_military_unknown', ask('military_status'));
    else {
      const done = ['completed', 'exempted', 'not_applicable'].includes(profile.militaryStatus);
      add('military', done ? 'pass' : 'fail', done ? 'military_ok' : 'military_not_done');
    }

    if (req.conflicts.includes('nationality')) add('nationality', 'unknown', 'conflicting_requirement');
    else if (req.nationalities === null) add('nationality', 'pass', 'not_required');
    else if (profile.nationality === null) add('nationality', 'unknown', 'profile_nationality_unknown', ask('nationality'));
    else {
      const accepted = req.nationalities.includes(profile.nationality);
      add('nationality', accepted ? 'pass' : 'fail', accepted ? 'nationality_ok' : 'nationality_mismatch');
    }

    const { minYears: min, maxYears: max } = req;
    if (req.conflicts.includes('experience')) add('experience', 'unknown', 'conflicting_requirement');
    else if (min === null && max === null) add('experience', 'pass', 'not_required');
    else if (profile.years === null) add('experience', 'unknown', 'profile_years_unknown', ask('years'));
    else if (min !== null && profile.years < min - policy.yearsBelowMinTolerance) add('experience', 'fail', 'experience_below_min');
    else if (max !== null && profile.years > max + policy.yearsAboveMaxTolerance) add('experience', 'fail', 'experience_above_max');
    else if (min !== null && profile.years < min) add('experience', 'pass', 'experience_near_min');
    else if (max !== null && profile.years > max) add('experience', 'pass', 'experience_above_range');
    else add('experience', 'pass', 'experience_in_range');

    for (const group of req.certificates) {
      const ids = SANAD_CERTIFICATE_IDS.filter((id) => group.anyOf.includes(id));
      const key = certificateQuestionKey(ids);
      const detail = { ids };
      if (ids.some((id) => profile.certificates.includes(id))) add('certificate', 'pass', 'certificate_held', undefined, detail);
      else if (profile.answers[key] === true) add('certificate', 'pass', 'certificate_confirmed', undefined, detail);
      else if (profile.answers[key] === false || profile.certificatesComplete) add('certificate', 'fail', 'certificate_missing', undefined, detail);
      else add('certificate', 'unknown', 'certificate_unconfirmed', { key, kind: 'profile', text: ids.join('|') }, detail);
    }
    for (const item of req.other) {
      const key = otherQuestionKey(item.field, item.text);
      const answer = profile.answers[key];
      add('other', answer === undefined ? 'unknown' : answer ? 'pass' : 'fail',
        answer === undefined ? 'other_unanswered' : answer ? 'other_confirmed' : 'other_unmet',
        answer === undefined ? { key, kind: 'job', text: item.text } : undefined, { text: item.text, key });
    }
  }

  const text = ' ' + normalizeKeyText((job.title + '\n' + (job.description ?? '')).replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/giu, ' '))
    .replace(/(^| )ال(?=\p{L})/gu, '$1') + ' ';
  const client = job.employer.confidential || HIRING_CLIENT.test(text);
  const labels = [job.applyEmail ? domainOf(job.applyEmail) : null, hostOf(job.applyUrl)]
    .flatMap(domain => domain && ![...FREE_MAIL_DOMAINS, ...PUBLISHER_DOMAINS].some(base => domainWithin(domain, base))
      ? domain.split('.').slice(0, -1).map(label => normalizeCompany(label).key) : []);
  const evident = (name: string | null) => {
    const key = normalizeCompany(name).key;
    if (!key) return false;
    if (job.employer.nameKeys.some(alias => employerMatches(key, alias))) return true;
    if (job.employer.confidential && key.length < 3) return false;
    if (client && text.includes(' ' + key + ' ')) return true;
    return labels.some(label => label && (employerMatches(key, label) || key.replaceAll(' ', '') === label.replaceAll(' ', '')));
  };
  if (evident(profile.currentEmployer)) add('employer', 'fail', 'current_employer');
  else if ([...profile.excludedEmployers, ...profile.protectedEmployers ?? []].some(evident)) add('employer', 'fail', 'excluded_employer');
  else add('employer', 'pass', job.employer.confidential ? 'employer_unknown' : 'employer_ok');

  const questionOrder = (key: string): number => {
    const index = ['years', 'city', 'gender', 'military_status', 'nationality'].indexOf(key);
    return index >= 0 ? index : key.startsWith('certificate:') ? 5 : 6;
  };
  const questions = [...new Map(checks.flatMap((c) => c.question ? [[c.question.key, c.question] as const] : [])).values()]
    .sort((a, b) => questionOrder(a.key) - questionOrder(b.key));
  return {
    verdict: checks.some((c) => c.status === 'fail') ? 'fail' : checks.some((c) => c.status === 'unknown') ? 'unknown' : 'pass',
    checks, questions,
    approval: job.employer.confidential ? ['confidential_employer'] : [],
    jobDataMissing: checks.some((c) => c.status === 'unknown' && !c.question),
  };
}
