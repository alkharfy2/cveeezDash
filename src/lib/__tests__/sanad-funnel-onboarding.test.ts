import './sanad-test-guard';
import assert from 'node:assert/strict';
import { initialFunnelState, upgradeFunnelState } from '../sanad/funnel/engine';
import * as p from '../sanad/funnel/onboarding';
import { cardTextAr, toMatchProfile } from '../sanad/funnel/profile';
import { ONBOARDING_STEPS, type ExtractedProfile } from '../sanad/funnel/types';
import { SanadMatchProfileSchema } from '../sanad/match/types';
import { Q_EXCLUDED } from '../sanad/funnel/copy';

const profile: ExtractedProfile = {
  track: 'accounting', roleIds: ['acc_general'], years: 4, cityText: 'القاهرة', governorate: 'cairo', metro: 'greater_cairo',
  gender: 'female', militaryStatus: null, nationality: 'EG', certificates: ['cma'], skills: ['excel'],
  currentEmployer: 'Acme', summaryAr: 'محاسبة', facts: [],
};
function values<T>(parser: (s: string) => p.Parsed<T>, inputs: string[], value: T): void {
  for (const input of inputs) assert.deepEqual(parser(input), { ok: true, value }, input);
}
function invalid(parser: (s: string) => unknown, inputs: string[]): void {
  for (const input of inputs) assert.deepEqual(parser(input), { ok: false }, input);
}
async function main(): Promise<void> {
  assert.equal(p.questionFor('excluded'), Q_EXCLUDED);
  assert(p.questionFor('excluded', 'Acme').includes('(شركتك الحالية «Acme» مش هقدّم فيها أصلاً)'));
  assert(!p.questionFor('excluded', 'Acme').includes('اسمها الصح'));
  values(p.parseRestrict, ['القاهرة الكبرى', 'القاهره الكبري', 'اي مكان', 'أي مكان في القاهرة الكبرى (القاهرة والجيزة)'], false);
  values(p.parseRestrict, ['في محافظتي بس', 'الجيزة بس'], true);
  invalid(p.parseRestrict, ['مش القاهرة الكبرى', 'القاهرة الكبرى أو محافظتي بس', 'القاهرة الكبرى ❌']);
  values(p.parseMilitary, ['الخدمة', 'أديت الخدمة'], 'completed');
  values(p.parseMilitary, ['مؤقت'], 'temporary_exemption');
  invalid(p.parseMilitary, ['معفي أو مؤجل', 'مش مؤجل', 'إعفاء']);
  values(p.parseNotice, ['أسبوعين'], 'two_weeks');
  values(p.parseNotice, ['أكتر'], 'more');
  invalid(p.parseNotice, ['أسبوعين أو شهر', 'مش فوراً']);
  values(p.parseApplyConsent, ['موافق'], 'granted');
  values(p.parseApplyConsent, ['مش موافق'], 'refused');
  invalid(p.parseApplyConsent, ['موافق أو مش موافق', 'موافق ❌', 'موافق\n٢', '١\nمش موافق', 'مش متأكد إني موافق']);
  values(p.parseSalary, ['25', 'يعني 25', 'تقريبا 25', 'تقريبًا 25', 'حوالي 25', 'في حدود 25', 'حاجة زي 25', 'على الأقل 25', '٢٥'], 25000);
  values(p.parseSalary, ['1'], 1000); values(p.parseSalary, ['300'], 300000);
  values(p.parseSalary, ['301'], 301); values(p.parseSalary, ['25 جنيه'], 25);
  assert.deepEqual(p.parseResidency(' مدينة نصر '), { ok: true, value: { governorate: 'cairo', metro: 'greater_cairo', text: 'مدينة نصر' } });
  assert.equal(p.parseResidency('الجيزة').ok, true);
  assert.equal(p.parseResidency('إسكندرية').ok, true);
  // All 27 governorates (owner's test: «سوهاج» was unknown).
  for (const [text, gov] of [['سوهاج', 'sohag'], ['المحافظة سوهاج', 'sohag'], ['أسيوط', 'assiut'], ['المنيا', 'minya'], ['الأقصر', 'luxor'], ['أسوان', 'aswan'], ['قنا', 'qena'], ['الفيوم', 'fayoum'], ['بني سويف', 'beni_suef'], ['كفر الشيخ', 'kafr_el_sheikh'], ['مرسى مطروح', 'matrouh'], ['العريش', 'north_sinai'], ['الوادي الجديد', 'new_valley']] as const) {
    const r = p.parseResidency(text); assert.ok(r.ok, text); if (r.ok) { assert.equal(r.value.governorate, gov, text); assert.equal(r.value.metro, null, text); }
  }
  assert.equal(p.parseResidency('محاسب أقصر طريق').ok, false, 'no bare «اقصر» alias');
  invalid(p.parseResidency, ['', 'مكان بعيد', 'دبي', 'القاهرة ودبي', 'القاهرة، إسكندرية']);
  values(p.parseRestrict, ['١', '1 أي مكان في القاهرة الكبرى', 'أي مكان'], false);
  values(p.parseRestrict, ['٢', 'محافظتي بس', 'نفس المحافظة'], true);
  invalid(p.parseRestrict, ['3', 'بعيد']);
  for (const [value, inputs] of [
    ['completed', ['١', 'اديت', 'خلصت جيش', 'ادي الخدمه', 'أدّيت الخدمة']],
    ['exempted', ['٢', 'معفي', 'إعفاء نهائي']], ['temporary_exemption', ['٣', 'إعفاء مؤقت']],
    ['postponed', ['٤', 'مؤجل', 'تأجيل']], ['not_applicable', ['٥', 'مش منطبق', 'مش منطبق عليا', 'بنت', 'أنثى']],
  ] as const) values(p.parseMilitary, [...inputs], value);
  invalid(p.parseMilitary, ['6', 'لسه', 'مش اديت', 'مش معفي', 'مش مؤجل', 'مأديتش', 'لسه ماخلصتش', 'اديت بس مش معفي']);
  for (const [value, inputs] of [
    ['immediate', ['١', 'فوراً', 'حالا', 'على طول']], ['two_weeks', ['٢', 'أسبوعين']],
    ['one_month', ['٣', 'خلال شهر']], ['more', ['٤', 'أكتر من شهر']],
  ] as const) values(p.parseNotice, [...inputs], value);
  invalid(p.parseNotice, ['5', 'بعدين', 'مش فورا', 'مش شهر', 'مش اسبوعين', 'مش اكتر من شهر', 'شهر او اسبوعين']);
  console.log('✓ residency, restriction, military and notice parsers');

  values(p.parseSalary, ['8000', '٨٠٠٠', '۸۰۰۰', '8 آلاف', '8 الاف', '8 الف', '8 أَلْف', '8k', '8 k', '8,000', '8٬000', '8.000', '8000-10000', '٨٠٠٠–١٠٠٠٠', '8k-10k'], 8000);
  values(p.parseSalary, ['0', '٠', 'مش فارقة', 'مش فارق'], 0);
  values(p.parseSalary, ['1,000,000'], 1_000_000);
  for (const currency of ['جنيه', 'جنية', 'ج', 'ج.م', 'egp', 'EGP', 'le', 'pound', 'pounds']) {
    values(p.parseSalary, [`8000 ${currency}`, `8 الاف ${currency}`, `8k ${currency}`], 8000);
  }
  values(p.parseSalary, ['8.5 الف', '٨٫٥ ألف', '8.5k egp', '٨٫٥ آلاف جنيه', '8.500 ألف'], 8500);
  values(p.parseSalary, ['1.001k'], 1001);
  values(p.parseSalary, ['8,000 جنيه', '٨٬٠٠٠ ج.م', '8.000 جنيه', '8000-10000 جنيه', '8k-10k egp'], 8000);
  values(p.parseSalary, ['8.5 ألف-10k جنيه'], 8500);
  values(p.parseSalary, [
    '8-10 الاف', '8 - 10 آلاف', 'من 8 ل 10 الاف', 'من 8000 لـ 10000',
    '8 الى 10 الاف', '8 إلى 10 آلاف', '8 to 10k', 'من ٨ ل ١٠ آلاف',
    '8–10k', '8k to 10k', '8000 إلى 10000', 'من 8 الى 10 آلاف جنيه',
  ], 8000);
  values(p.parseSalary, ['1000-10k'], 1000); // Only a lower bound below 1000 inherits thousands.
  invalid(p.parseSalary, ['10-8 الاف', 'من 10000 لـ 8000', '8 to 10 to 12k', 'من 8 ل', '8 إلى فلوس', '1001-1k', '999-1001k']);
  invalid(p.parseSalary, ['8.5', '٨٫٥', '8.5 جنيه', '٨٫٥ egp', '8.5.5 الف', '8.0001k', '8,00 جنيه', '1000.001 الف', '8000 usd']);
  console.log('✓ salary currencies, decimal thousands and ranges; bare decimals and malformed amounts rejected');
  invalid(p.parseSalary, ['', 'فلوس', '-1', '1000001', '8 million', '10000-8000', '8000foo', 'Infinity']);
  values(p.parseCurrentEmployer, ['لا', 'لأ', 'مش شغال', 'مش شغالة', 'لا مش شغال', 'لا انا عاطل', 'لا أنا عاطلة', 'مفيش', 'لا مفيش'], null);
  values(p.parseCurrentEmployer, [' Acme '], 'Acme');
  values(p.parseCurrentEmployer, ['x'.repeat(130)], 'x'.repeat(120));
  invalid(p.parseCurrentEmployer, ['', 'x', 'اه', 'أه', 'ايوه', 'أيوه', 'نعم', 'yes', 'YES', 'ok', ' OK ', 'ايوه كده', 'لا شكرا']);
  values(p.parseCurrentEmployer, ['Yes Company'], 'Yes Company');
  values(p.parseCurrentEmployer, ['OK Industries'], 'OK Industries');
  values(p.parseExcluded, ['لا', 'لأ', 'مفيش', 'لا مفيش', 'لا شكرا', 'لأ شكراً'], []);
  values(p.parseExcluded, ['لا شكرا للصناعة، No Company، مش شغال للتجارة'], ['لا شكرا للصناعة', 'No Company', 'مش شغال للتجارة']);
  values(p.parseExcluded, ['ألف، باء, جيم؛ دال; هاء/واو\n زاي و حاء'], ['ألف', 'باء', 'جيم', 'دال', 'هاء', 'واو', 'زاي', 'حاء']);
  const names = Array.from({ length: 21 }, (_, i) => `Company ${i}`);
  // Review round 2, S2#15: 21 names are refused with a reason (never cut to 20); exactly 20 are kept.
  assert.deepEqual(p.parseExcluded(names.join(',')), { ok: false, reason: 'too_many' });
  values(p.parseExcluded, [names.slice(0, 20).join(',')], names.slice(0, 20));
  values(p.parseExcluded, ['x'.repeat(130)], ['x'.repeat(120)]);
  invalid(p.parseExcluded, ['', ' ، ; / \n']);
  values(p.parseApplyConsent, ['١', 'موافق', 'yes'], 'granted');
  values(p.parseApplyConsent, ['٢', 'مش موافق', 'لأ'], 'refused');
  invalid(p.parseApplyConsent, ['يمكن']);
  console.log('✓ numeric bounds, employer/exclusion limits and explicit apply consent');

  const state = initialFunnelState({ nowMs: 0 }); state.profile = structuredClone(profile);
  const before = structuredClone(state);
  assert.equal(toMatchProfile(state, 'id'), null);
  assert.equal(p.firstStep(state), 'residency');
  assert.equal(p.nextStep(state, 'residency'), 'military'); // gender is not confirmed yet
  assert.deepEqual(state, before);
  state.profileConfirmedAtMs = 0;
  // Legacy confirmations never covered the model's demographics.
  const legacy = structuredClone(state);
  delete legacy.profileDemographics;
  legacy.onboarding = { step: 'notice', retries: 0, answers: { militaryStatus: 'not_applicable' } };
  assert.equal(upgradeFunnelState(legacy).onboarding?.answers.militaryStatus, null);
  assert.equal(legacy.onboarding.answers.militaryStatus, 'not_applicable', 'migration is pure');
  assert.equal(p.nextStep(state, 'residency'), 'military');
  assert.equal(p.skippedAnswers(state).militaryStatus, undefined);
  assert.equal(toMatchProfile(state, 'id')?.gender, null);
  assert.equal(toMatchProfile(state, 'id')?.nationality, null);
  state.profile!.militaryStatus = 'exempted';
  assert.equal(toMatchProfile(state, 'id')?.militaryStatus, null);
  state.profile!.militaryStatus = null;
  const card = cardTextAr(state.profile!);
  for (const line of ['النوع: أنثى', 'الجنسية: مصري']) assert.ok(card.includes(line));
  assert.ok(!card.includes('موقف الجيش') && !card.includes('مش معروف'));
  state.profileDemographics = { gender: 'female', militaryStatus: null, nationality: 'EG', confirmed: false };
  assert.equal(p.nextStep(state, 'residency'), 'military');
  state.profileDemographics.confirmed = true;
  state.onboarding = { step: 'residency', retries: 0, answers: {} };
  assert.equal(p.nextStep(state, 'residency'), 'notice');
  assert.equal(p.nextStep(state, 'salary'), 'excluded');
  state.onboarding.answers = { ...p.skippedAnswers(state), residency: { governorate: 'giza', metro: 'greater_cairo', text: 'الجيزة' },
    restrictToGovernorate: true, excludedEmployers: ['Excluded'] };
  assert.equal(p.nextStep(state, 'residency'), 'restrict');
  assert.equal(p.nextStep(state, 'restrict'), 'notice');
  assert.equal(p.nextStep(state, 'apply_consent'), null);
  assert.equal(state.onboarding.answers.militaryStatus, 'not_applicable');
  assert.equal(state.onboarding.answers.currentEmployer, 'Acme');
  state.onboarding.answers.militaryStatus = null;
  assert.equal(toMatchProfile(state, 'id')?.militaryStatus, null, 'an unknown onboarding answer overrides the CV');
  for (const step of ONBOARDING_STEPS) assert.ok(p.questionFor(step));
  const mapped = toMatchProfile(state, 'id'); assert.ok(mapped);
  assert.ok(SanadMatchProfileSchema.safeParse(mapped).success);
  assert.deepEqual(mapped.city, { governorate: 'giza', metro: 'greater_cairo' });
  assert.deepEqual(mapped.excludedEmployers, ['Excluded']);
  assert.equal(mapped.restrictToGovernorate, true);
  const replacement = structuredClone(state);
  replacement.profile!.currentEmployer = 'NewCo';
  assert.equal(toMatchProfile(replacement, 'id')?.currentEmployer, 'Acme');
  // Review round 2, S2#15: Sanad's own protection is a separate list, never the customer's 20.
  assert.deepEqual(toMatchProfile(replacement, 'id')?.excludedEmployers, ['Excluded']);
  assert.deepEqual(toMatchProfile(replacement, 'id')?.protectedEmployers, ['NewCo']);
  replacement.profile!.currentEmployer = 'ACME';
  assert.deepEqual(toMatchProfile(replacement, 'id')?.excludedEmployers, ['Excluded'], 'normalized current employer is already protected');
  assert.equal(toMatchProfile(replacement, 'id')?.protectedEmployers, undefined);
  replacement.profile!.currentEmployer = 'NewCo'; replacement.onboarding!.answers.excludedEmployers = ['NEWCO'];
  assert.deepEqual(toMatchProfile(replacement, 'id')?.excludedEmployers, ['NEWCO']);
  assert.equal(toMatchProfile(replacement, 'id')?.protectedEmployers, undefined);
  replacement.onboarding!.answers.excludedEmployers = Array.from({ length: 20 }, (_, i) => `Excluded${i}`);
  assert.equal(toMatchProfile(replacement, 'id')?.excludedEmployers.length, 20, 'a full list plus a new employer keeps matching');
  assert.deepEqual(toMatchProfile(replacement, 'id')?.protectedEmployers, ['NewCo']);
  replacement.profile!.currentEmployer = 'x'.repeat(121);
  assert.equal(toMatchProfile(replacement, 'id'), null, 'overlong employer cannot be silently truncated');
  state.onboarding.answers.currentEmployer = null;
  assert.equal(toMatchProfile(state, 'id')?.currentEmployer, null);
  state.profile!.roleIds = ['acc_general', 'eng_civil', 'acc_general', 'acc_cost'];
  assert.deepEqual(toMatchProfile(state, 'id')?.roleIds, ['acc_general', 'acc_cost']);
  assert.equal(toMatchProfile(state, 'bad|id'), null);
  state.profile!.track = null; assert.equal(toMatchProfile(state, 'id'), null);
  state.profile!.track = 'engineering'; assert.deepEqual(toMatchProfile(state, 'id')?.roleIds, ['eng_civil']);
  state.profile!.roleIds = []; assert.equal(toMatchProfile(state, 'id'), null);
  assert.equal(state.profile!.governorate, 'cairo');
  console.log('✓ pure step skipping and confirmed, schema-valid profile mapping with onboarding overrides');
}
main().catch(err => { console.error(err); process.exitCode = 1; });
// Live Muse test Dec 21: a residence correction typed while another onboarding question is open.
{
  const giza = { governorate: 'giza', metro: 'greater_cairo' };
  assert.deepEqual(p.residencyCorrection('لا استنى انا ساكن فاكتوبر مش الدقي'), { ...giza, text: 'اكتوبر' });
  assert.deepEqual(p.residencyCorrection('انا ساكن في المعادي'), { governorate: 'cairo', metro: 'greater_cairo', text: 'المعادي' });
  assert.deepEqual(p.residencyCorrection('معلش أنا ساكن في 6 أكتوبر'), { ...giza, text: '6 اكتوبر' });
  assert.deepEqual(p.residencyCorrection('ساكن بالدقي'), { ...giza, text: 'الدقي' });
  assert.deepEqual(p.residencyCorrection('ساكن في فيصل'), { ...giza, text: 'فيصل' });
  assert.equal(p.residencyCorrection('ساكن ف بنها')?.governorate, 'qalyubia');
  for (const text of ['ساكن', 'انا ساكن فين؟', 'عايش في الامارات', 'ساكن في المريخ', 'عايز شغل في المعادي', 'المعادي',
    `انا ساكن في المعادي ${'و'.repeat(100)}`])
    assert.equal(p.residencyCorrection(text), null, text);
  for (const text of ['اكتوبر', 'فاكتوبر', 'مدينة اكتوبر', '6 اكتوبر', 'السادس من أكتوبر'])
    assert.equal(p.parseResidency(text).ok && (p.parseResidency(text) as { value: { governorate: string } }).value.governorate, 'giza', text);
  // Audit #17/#18/#19 (Dec 21).
  assert.deepEqual(p.parseMilitary('معفي مؤقت'), { ok: true, value: 'temporary_exemption' });
  assert.deepEqual(p.parseMilitary('معفي'), { ok: true, value: 'exempted' });
  assert.deepEqual(p.parseMilitary('معفي أو مؤجل'), { ok: false });
  assert.deepEqual(p.parseNotice('بعد شهر ونص'), { ok: true, value: 'more' });
  assert.deepEqual(p.parseNotice('خلال شهر'), { ok: true, value: 'one_month' });
  assert.deepEqual(p.parseNotice('أسبوعين أو شهر'), { ok: false });
  assert.deepEqual(p.parseExcluded('Acme وNile'), { ok: true, value: ['Acme', 'Nile'] });
  assert.deepEqual(p.parseExcluded('النيل والأهرام'), { ok: true, value: ['النيل', 'الأهرام'] });
  assert.deepEqual(p.parseExcluded('Acme and Nile'), { ok: true, value: ['Acme', 'Nile'] });
  for (const name of ['Procter & Gamble', 'شركة وادي دجلة', 'اوراسكوم']) assert.deepEqual(p.parseExcluded(name), { ok: true, value: [name] });
  {
    const metroOnly = initialFunnelState({ nowMs: 1 });
    metroOnly.onboarding = { step: 'residency', retries: 0, answers: { residency: { governorate: null, metro: 'greater_cairo', text: 'القاهرة والجيزة' } } };
    assert.equal(p.stepApplies(metroOnly, 'restrict'), false, 'no governorate-only option without a governorate');
    metroOnly.onboarding.answers.residency = { governorate: 'giza', metro: 'greater_cairo', text: 'الدقي' };
    assert.equal(p.stepApplies(metroOnly, 'restrict'), true);
  }
  console.log('✓ Dec-21 residence correction mid-onboarding and bare «اكتوبر»');
}
