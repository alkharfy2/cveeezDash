import { normalizeDigits, normalizeLoose, normalizeText } from '../../funnel/arabic';
import { resolvePlace } from '../jobs/places';
import type { MilitaryStatus } from '../match/types';
import * as copy from './copy';
import { approvalCore, menuLabelChoice, yesNo } from './grammar';
import { demographicsConfirmed } from './profile';
import { ONBOARDING_STEPS, type FunnelState, type NoticePeriod, type OnboardingAnswers, type OnboardingStep } from './types';

export type Parsed<T> = { ok: true; value: T } | { ok: false; reason?: 'too_many' };
const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const invalid = { ok: false } as const;
const entries = (text: string): string[] => text.split(' · ').map(normalizeLoose);
const is = (text: string, values: readonly string[]): boolean => values.includes(normalizeLoose(text));

function applicable(state: FunnelState, step: OnboardingStep): boolean {
  // Audit #17: «القاهرة والجيزة» resolves a metro but no governorate; «محافظتي بس» would then match nothing, so the
  // governorate-only question is asked only when there is a governorate to restrict to.
  if (step === 'restrict') return state.onboarding?.answers.residency?.metro === 'greater_cairo' && !!state.onboarding.answers.residency.governorate;
  if (step === 'military') return !(demographicsConfirmed(state) && state.profile?.gender === 'female');
  if (step === 'current_employer') return !state.profile?.currentEmployer;
  return true;
}
export function firstStep(state: FunnelState): OnboardingStep | null {
  return ONBOARDING_STEPS.find((step) => applicable(state, step)) ?? null;
}
export function nextStep(state: FunnelState, after: OnboardingStep): OnboardingStep | null {
  return ONBOARDING_STEPS.slice(ONBOARDING_STEPS.indexOf(after) + 1).find((step) => applicable(state, step)) ?? null;
}
/** Defaults for skipped questions; return a new object so the ordering helpers stay pure. */
export function skippedAnswers(state: FunnelState): OnboardingAnswers {
  return {
    ...state.onboarding?.answers,
    ...(demographicsConfirmed(state) && state.profile?.gender === 'female' ? { militaryStatus: 'not_applicable' as const } : {}),
    ...(state.profile?.currentEmployer && state.onboarding?.answers.currentEmployer === undefined
      ? { currentEmployer: state.profile.currentEmployer } : {}),
  };
}
const questions: Record<OnboardingStep, string> = {
  residency: copy.Q_RESIDENCY, restrict: copy.Q_RESTRICT, military: copy.Q_MILITARY, notice: copy.Q_NOTICE,
  salary: copy.Q_SALARY, current_employer: copy.Q_CURRENT_EMPLOYER, excluded: copy.Q_EXCLUDED, apply_consent: copy.Q_APPLY_CONSENT_V1,
};
export const questionFor = (step: OnboardingStep, employer?: string | null): string => step === 'excluded'
  ? copy.excludedQuestionAr(employer) : questions[step];

/** A residency answer of bare «اكتوبر» / «فاكتوبر» means the city (the place index needs «6 اكتوبر», since the
 *  bare month is ambiguous in job text). Only applied to a residency answer. */
const octoberCity = (text: string): string =>
  /(?:^|\s)(?:6|السادس من)\s+[فب]?اكتوبر/u.test(normalizeText(text)) ? text
    : normalizeText(text).replace(/(^|\s)[فب]?اكتوبر(?=\s|$)/u, '$16 اكتوبر');
export function parseResidency(text: string): Parsed<NonNullable<OnboardingAnswers['residency']>> {
  const place = resolvePlace(octoberCity(text));
  if (place.nonEgypt || place.conflict || (!place.governorate && !place.metro)) return invalid;
  return ok({ governorate: place.governorate, metro: place.metro, text: text.trim().slice(0, 80) });
}
/** «لا استنى انا ساكن فاكتوبر مش الدقي» while another onboarding question is open (live test Dec 21). */
const residencyLead = /^(?:(?:لا|لاء|استني|استنا|معلش|قصدي|اصلا|انا|بس|طب|و)\s+)*(?:ساكن|ساكنه|سكني|عايش|عايشه|قاعد|قاعده|مقيم|مقيمه)\s+(.+)$/u;
export function residencyCorrection(text: string): NonNullable<OnboardingAnswers['residency']> | null {
  if (text.trim().length >= 100) return null;
  // normalizeText (not Loose): Loose drops the article, and «معادي» no longer resolves.
  const match = residencyLead.exec(normalizeText(text).replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim());
  if (!match) return null;
  // Drop the place being corrected («… مش الدقي») and a leading «في/ف/ب».
  const place = match[1].split(/\s+(?:مش|بدل|مو)\s+/u)[0].replace(/^(?:في|ف|ب)\s+/u, '').trim();
  // The detached form first, so the stored/echoed place reads «اكتوبر», not «فاكتوبر».
  for (const candidate of [place.replace(/^[فب](?=\S{3,})/u, ''), place]) {
    const parsed = candidate ? parseResidency(candidate) : invalid;
    if (parsed.ok) return parsed.value;
  }
  return null;
}
/** Whether a step still applies after an earlier answer changed. */
export const stepApplies = (state: FunnelState, step: OnboardingStep): boolean => applicable(state, step);
const anywhere = entries('أي مكان');
const local = entries('محافظتي بس · نفس المحافظه');
export function parseRestrict(text: string): Parsed<boolean> {
  const choice = menuLabelChoice(text, [
    ['أي مكان في القاهرة الكبرى (القاهرة والجيزة)', 'أي مكان في القاهرة الكبرى', ...anywhere, 'القاهرة الكبرى'],
    ['محافظتي بس', 'في محافظتي بس', 'الجيزة بس', 'القاهرة بس', ...local],
  ]);
  return choice === 1 ? ok(false) : choice === 2 ? ok(true) : invalid;
}
const militaryWords: [MilitaryStatus, string[]][] = [
  ['temporary_exemption', entries('اعفاء مؤقت · معفي مؤقت · معفي مؤقتا · معفى مؤقت · معافى مؤقت · مؤقت')], ['not_applicable', entries('مش منطبق · مش منطبق عليا · بنت · انثى')],
  ['completed', entries('اديت · خلصت جيش · ادي الخدمه · أديت الخدمة')],
  ['exempted', entries('معفي · اعفاء نهائي')], ['postponed', entries('مؤجل · تاجيل')],
];
const militaryChoices: MilitaryStatus[] = ['completed', 'exempted', 'temporary_exemption', 'postponed', 'not_applicable'];
export function parseMilitary(text: string): Parsed<MilitaryStatus> {
  const choice = menuLabelChoice(text, militaryChoices.map(value => militaryWords.find(([status]) => status === value)![1]));
  if (choice) return ok(militaryChoices[choice - 1]);
  return invalid;
}
const noticeWords: [NoticePeriod, string[]][] = [
  ['immediate', entries('فورا · حالا · على طول')], ['two_weeks', entries('اسبوعين · خلال اسبوعين')],
  ['more', entries('اكتر من شهر · شهر ونص · شهر و نص · شهرين · 2 شهر · تلات شهور · 3 شهور · اكتر من كده')], ['one_month', entries('شهر · خلال شهر')],
];
const noticeChoices: NoticePeriod[] = ['immediate', 'two_weeks', 'one_month', 'more'];
export function parseNotice(text: string): Parsed<NoticePeriod> {
  const choice = menuLabelChoice(text, noticeChoices.map(value => noticeWords.find(([status]) => status === value)![1]));
  if (choice && choice <= 4) return ok(noticeChoices[choice - 1]);
  return invalid;
}
const salaryAny = entries('مش فارقه · مش فارق');
const thousands = entries('آلاف · ألف · k');
const currencies = entries('جنيه · جنية · ج · ج.م · egp · le · pound · pounds');
function hasThousandsUnit(suffix: string): boolean {
  const value = normalizeLoose(suffix);
  return thousands.some(word => value === word || currencies.some(currency => value === `${word} ${currency}`));
}
function salaryAmount(text: string): number | null {
  // Parse numeric punctuation before loose normalization; a dot may be a decimal or grouping mark.
  const match = text.trim().match(/^(\d+(?:[.,٬٫]\d+)*)\s*([\p{L}\p{M}ـ.()\s]*)$/u);
  if (!match) return null;
  const suffix = normalizeLoose(match[2]);
  const unit = hasThousandsUnit(match[2]);
  if (!unit && (match[2].trim() ? !currencies.includes(suffix) : false)) return null;
  if (unit) {
    if (!/^(?:\d+|\d{1,3}(?:[,٬]\d{3})+)(?:[.٫]\d+)?$/u.test(match[1])) return null;
    const [whole, fraction = ''] = match[1].replace(/[,٬]/g, '').split(/[.٫]/u);
    // Scale exactly to pounds, avoiding floating-point rejections of values such as 1.001k.
    if (/[1-9]/.test(fraction.slice(3))) return null;
    return Number(whole) * 1000 + Number(fraction.slice(0, 3).padEnd(3, '0'));
  }
  if (!/^(?:\d+|\d{1,3}(?:[,٬.]\d{3})+)$/u.test(match[1])) return null;
  return Number(match[1].replace(/[,٬.]/g, ''));
}
export function parseSalary(text: string): Parsed<number> {
  if (is(text, salaryAny)) return ok(0);
  const range = salaryInput(text).replace(/^من\s+/u, '')
    .split(/[-–]|\s+(?:لـ?|الى|إلى|to)\s*(?=\d)/u);
  if (range.length > 2) return invalid;
  let amount = salaryAmount(range[0]);
  if (range.length === 1 && salaryShorthand(text) && amount !== null) amount *= 1000;
  const upper = range.length === 1 ? amount : salaryAmount(range[1]);
  const suffix = (bound: string) => bound.trim().replace(/^[\d.,٬٫]+\s*/u, '');
  if (range.length === 2 && amount !== null && amount < 1000
    && !hasThousandsUnit(suffix(range[0])) && hasThousandsUnit(suffix(range[1]))) amount *= 1000;
  return amount !== null && upper !== null && Number.isInteger(amount) && amount >= 0 && amount <= 1_000_000
    && upper >= amount && upper <= 1_000_000 ? ok(amount) : invalid;
}
const unemployed = entries('لا · لأ · مش شغال · مش شغاله · لا مش شغال · لا مش شغاله · عاطل · عاطله · انا عاطل · انا عاطله · لا انا عاطل · لا انا عاطله · مفيش · لا مفيش');
function salaryInput(text: string): string {
  return normalizeDigits(text).toLowerCase().trim()
    .replace(/^(?:(?:يعني|تقريبا[ً]?|تقريبًا|حوالي|في حدود|حاجة زي|حاجه زي|على الأقل|علي الاقل)\s*[،,]?\s*)+/u, '');
}
export function salaryShorthand(text: string): boolean {
  const value = salaryInput(text);
  return /^\d+$/u.test(value) && Number(value) >= 1 && Number(value) <= 300;
}
const bareEmployerYes = entries('اه · ايوه · نعم · yes · ok · ايوه كده · لا شكرا');
export function parseCurrentEmployer(text: string): Parsed<string | null> {
  if (is(text, unemployed)) return ok(null);
  if (is(text, bareEmployerYes)) return invalid;
  const value = text.trim().slice(0, 120);
  return value.length >= 2 ? ok(value) : invalid;
}
export const MAX_EXCLUDED_EMPLOYERS = 20;
const noExcluded = entries('لا · لأ · مفيش · لا مفيش · لا شكرا · لأ شكرا');
export function parseExcluded(text: string): Parsed<string[]> {
  if (is(text, noExcluded)) return ok([]);
  // Audit #19: «Acme وNile» / «النيل والأهرام» are two names (attached «و» before a Latin name or before «ال»), as are
  // «A and B». «&» stays inside a name («Procter & Gamble»), and so does a word-internal «و» («اوراسكوم»).
  const names = text.split(/[،,؛;\/\n\r]+|\s+و\s+|\s+و(?=[A-Za-z])|\s+و(?=ال\S)|\s+and\s+/iu)
    .map((name) => name.trim().slice(0, 120)).filter(Boolean);
  // Review round 2, S2#15: never keep the first 20 in silence; the customer chooses which names matter.
  if (names.length > MAX_EXCLUDED_EMPLOYERS) return { ok: false, reason: 'too_many' };
  return names.length ? ok(names) : invalid;
}
export function parseApplyConsent(text: string): Parsed<'granted' | 'refused'> {
  const answer = yesNo(text);
  const choice = menuLabelChoice(text, [['موافق'], ['مش موافق', 'غير موافق']]);
  return answer === 'yes' || (choice === 1 && approvalCore(text) !== null) ? ok('granted') : answer === 'no' || choice === 2 ? ok('refused') : invalid;
}
