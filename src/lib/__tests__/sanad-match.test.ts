import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { normalizeText } from '../funnel/arabic';
import { resolvePlace } from '../sanad/jobs/places';
import { sanadLog } from '../sanad/redact';
import type { JobRequirements } from '../sanad/jobs/vocab';
import { SANAD_CERTIFICATE_IDS, SANAD_SKILL_IDS } from '../sanad/jobs/vocab';
import { SANAD_ROLE_IDS, SANAD_ROLES } from '../sanad/jobs/roles';
import { effectiveRoleId, matchJobFromVacancy } from '../sanad/match/job';
import { DEFAULT_MATCH_POLICY, loadMatchPolicy, resolveMatchPolicy, SANAD_MATCH_CONFIG_DOC } from '../sanad/match/policy';
import { allocationEligible, matchJob, previewEligible, rankJobsForProfile, rankProfilesForJob } from '../sanad/match/rank';
import { certificateQuestionKey, evaluateRequirements, isJuniorTitle, otherQuestionKey } from '../sanad/match/requirements';
import { CERTIFICATE_LABEL_AR, exclusionReasonAr, formatYearsAr, matchReasonsAr, questionAr, ROLE_LABEL_AR, SKILL_LABEL } from '../sanad/match/reasons';
import { scoreMatch } from '../sanad/match/score';
import { parseMatchProfile, type MatchResult, type RequirementCheck, type SanadMatchJob, type SanadMatchProfile } from '../sanad/match/types';

const nowMs = Date.parse('2026-11-23T10:00:00+02:00');
const ctx = { nowMs, policy: DEFAULT_MATCH_POLICY };
const DAY = 86_400_000;
function requirements(patch: Partial<JobRequirements> = {}): JobRequirements {
  return {
    version: 'req-v1', source: 'code', gender: null, militaryRequired: false, nationalities: null,
    minYears: 3, maxYears: 5, certificates: [], preferredCertificates: [], residency: null, other: [], conflicts: [], ...patch,
  };
}
function profile(patch: Partial<SanadMatchProfile> = {}): SanadMatchProfile {
  return {
    id: 'customer-1', track: 'accounting', roleIds: ['acc_general', 'acc_cost', 'acc_audit'], years: 4,
    city: { governorate: 'cairo', metro: 'greater_cairo' }, restrictToGovernorate: false,
    gender: 'male', militaryStatus: 'completed', nationality: 'EG', certificates: [], certificatesComplete: false,
    skills: ['odoo', 'excel', 'tax', 'vat'], currentEmployer: null, excludedEmployers: [], answers: {}, ...patch,
  };
}
function job(patch: Partial<SanadMatchJob> = {}): SanadMatchJob {
  return {
    vacancyId: 'vacancy-1', title: 'محاسب', roleId: 'acc_general', track: 'accounting',
    place: { governorate: 'cairo', metro: 'greater_cairo', nonEgypt: false, conflict: false },
    seniority: 'mid_3_5', earliestMs: nowMs - 3_600_000, eligible: true, eligibleEmail: true, eligibleKit: true,
    ambiguousIdentity: false, employer: { id: 'company-1', nameKeys: ['acme'], confidential: false },
    requirements: requirements(), skills: ['odoo', 'excel', 'tax', 'vat'], specializations: [], ...patch,
  };
}
function check(p: SanadMatchProfile, j: SanadMatchJob, id: string): RequirementCheck {
  const found = evaluateRequirements(p, j, ctx).checks.find((c) => c.id === id);
  assert.ok(found, `missing ${id}`);
  return found;
}
const failures: { code: string; id: string; p?: SanadMatchProfile; j: SanadMatchJob }[] = [
  { code: 'job_closed', id: 'job_open', j: job({ eligible: false }) },
  { code: 'job_expired', id: 'job_open', j: job({ earliestMs: nowMs - 11 * DAY }) },
  { code: 'role_unclassified', id: 'role', j: job({ roleId: null, track: null }) },
  { code: 'role_mismatch', id: 'role', j: job({ roleId: 'eng_civil', track: 'engineering' }) },
  { code: 'location_abroad', id: 'location', j: job({ place: { ...job().place, nonEgypt: true } }) },
  { code: 'location_abroad', id: 'location', j: job({ title: 'Account Executive-Miami/South Florida' }) },
  { code: 'title_is_sentence', id: 'title', j: job({ title: "We're looking for a creative and proactive Content Creator to join our team" }) },
  { code: 'title_is_sentence', id: 'title', j: job({ title: 'Mastery of professional graphic design and video editing tools.' }) },
  { code: 'title_is_sentence', id: 'title', j: job({ title: 'If you’re passionate about creating engaging content, we’d love to meet you' }) },
  { code: 'reserved_post', id: 'title', j: job({ title: 'Junior Administrative Assistant (Disability Hiring)' }) },
  { code: 'title_is_sentence', id: 'title', j: job({ title: 'تجميع وظايف اليوم الاربعاء 16-12-2026 لكافة التخصيصات والمؤهلات في مصر — مطلوب خدمة عملاء' }) },
  { code: 'language_not_covered', id: 'title', j: job({ title: 'Customer Service Representative - Greek Speaking' }) },
  { code: 'internship_for_experienced', id: 'seniority', p: profile({ years: 17 }), j: job({ title: 'Administrative Assistant Intern', seniority: 'unspecified', requirements: requirements({ minYears: null, maxYears: null }) }) },
  { code: 'internship_for_experienced', id: 'seniority', p: profile({ years: 17 }), j: job({ title: 'سكرتيرة متدربة', seniority: 'fresh_grad', requirements: requirements({ minYears: null, maxYears: null }) }) },
  { code: 'junior_for_experienced', id: 'seniority', p: profile({ years: 23 }), j: job({ title: 'Junior Store Keeper', requirements: requirements({ minYears: null, maxYears: null }) }) },
  { code: 'location_conflict', id: 'location', j: job({ place: { ...job().place, conflict: true } }) },
  { code: 'other_area', id: 'location', j: job({ place: { ...job().place, governorate: 'alexandria', metro: 'alexandria' } }) },
  { code: 'residency_mismatch', id: 'residency', j: job({ requirements: requirements({ residency: { governorate: 'giza', metro: 'greater_cairo', text: 'الجيزة' } }) }) },
  { code: 'gender_mismatch', id: 'gender', j: job({ requirements: requirements({ gender: 'female' }) }) },
  { code: 'military_not_done', id: 'military', p: profile({ militaryStatus: 'postponed' }), j: job({ requirements: requirements({ militaryRequired: true }) }) },
  { code: 'nationality_mismatch', id: 'nationality', j: job({ requirements: requirements({ nationalities: ['SA'] }) }) },
  { code: 'experience_below_min', id: 'experience', p: profile({ years: 1.9 }), j: job() },
  { code: 'experience_above_max', id: 'experience', p: profile({ years: 8.1 }), j: job() },
  { code: 'certificate_missing', id: 'certificate', p: profile({ certificatesComplete: true }), j: job({ requirements: requirements({ certificates: [{ anyOf: ['cma', 'cpa'] }] }) }) },
  { code: 'other_unmet', id: 'other', p: profile({ answers: { [otherQuestionKey('other', 'شيفت مسائي')]: false } }), j: job({ requirements: requirements({ other: [{ field: 'other', text: 'شيفت مسائي' }] }) }) },
  { code: 'current_employer', id: 'employer', p: profile({ currentEmployer: 'Acme LLC' }), j: job() },
  { code: 'excluded_employer', id: 'employer', p: profile({ excludedEmployers: ['Acme LLC'] }), j: job() },
];

async function main(): Promise<void> {
  for (const title of ['Junior Store Keeper', 'محاسب حديث التخرج', 'Fresh Graduates – Call Center', 'Accountant (Entry Level)']) assert.ok(isJuniorTitle(title, null), title);
  for (const title of ['Customer Service Agent – Graduates Only', 'Executive Assistant', 'Store Keeper']) assert.ok(!isJuniorTitle(title, null), title);
  assert.ok(!isJuniorTitle('Junior Accountant', 3), 'three years asked: not a beginner post');
  const staleRole = matchJobFromVacancy('stale-role', { roleId: 'eng_technical_office',
    title: 'Technical Office Manager – MEP ( electrotechnical works )' });
  assert.equal(staleRole.roleId, 'eng_mep'); assert.equal(staleRole.track, 'engineering');
  const civil = profile({ track: 'engineering', roleIds: ['eng_site', 'eng_civil', 'eng_qs', 'eng_technical_office'] });
  assert.equal(check(civil, staleRole, 'role').code, 'role_mismatch');
  const mep = profile({ track: 'engineering', roleIds: ['eng_mep', 'eng_site', 'eng_technical_office'] });
  for (const [title, expected] of [
    ['Architectural Technical Office Engineer', 'eng_architect'], ['Technical Office Engineer – Ductwork', 'eng_mechanical'],
    ['Electrical Site Engineer', 'eng_electrical'], ['مهندس موقع تكييف', 'eng_mechanical'], ['Plumbing Site Engineer', 'eng_mep'],
  ] as const) {
    const vacancy = matchJobFromVacancy('discipline', { title, roleId: 'eng_technical_office' });
    assert.equal(vacancy.roleId, expected, title);
    assert.equal(check(civil, vacancy, 'role').code, 'role_mismatch', title);
  }
  for (const title of ['Civil Site Engineer', 'Structural Technical Office Engineer', 'مهندس مكتب فني مدني']) {
    const vacancy = matchJobFromVacancy('civil', { title, roleId: 'eng_site' });
    assert.equal(check(mep, vacancy, 'role').code, 'role_mismatch', title);
    assert.equal(check(civil, vacancy, 'role').code, 'role_secondary', title);
  }
  assert.equal(check(civil, matchJobFromVacancy('generic', { title: 'Technical Office Engineer' }), 'role').code, 'role_secondary');
  const unclassified = matchJobFromVacancy('stale-unknown', { roleId: 'eng_technical_office', title: 'Synthetic unknown job' });
  assert.equal(unclassified.roleId, 'eng_technical_office'); assert.equal(unclassified.track, 'engineering');
  // S2#7: a title the current classifier vetoes for its stored role loses that role; an unreadable one keeps it.
  assert.equal(matchJobFromVacancy('stale-tech', { roleId: 'eng_electrical', title: 'Electrical & Instrumentation Technician' }).roleId, null);
  assert.equal(matchJobFromVacancy('stale-tech', { roleId: 'eng_electrical', title: 'Electrical Technician' }).roleId, 'trd_electrician', '#146');
  const itArchitect = matchJobFromVacancy('stale-it', { roleId: 'eng_architect', title: 'Software Architect' });
  // Dec 17: IT architects now belong to the tech track; never the building discipline.
  assert.equal(itArchitect.roleId, 'tech_software'); assert.equal(itArchitect.track, 'tech');
  assert.equal(effectiveRoleId({ roleId: 'eng_technical_office', title: '  ' }), 'eng_technical_office');
  assert.equal(effectiveRoleId({ roleId: 'not_a_role', title: null }), null);
  // Stage 2 #1: confidential metadata cannot bypass posting evidence.
  const unnamedEmployer = { id: 'unnamed', nameKeys: [], confidential: true };
  for (const evidence of [
    { title: 'Accountant at Acme LLC' }, { description: 'Employer: ACME. Send your CV.' },
    { applyEmail: 'hr@acme.com' },
  ]) {
    const j = job({ employer: unnamedEmployer, ...evidence });
    assert.equal(check(profile({ currentEmployer: 'Acme LLC' }), j, 'employer').code, 'current_employer');
    assert.equal(check(profile({ excludedEmployers: ['Acme'] }), j, 'employer').code, 'excluded_employer');
    assert.equal(check(profile({ protectedEmployers: ['Acme'] }), j, 'employer').code, 'excluded_employer', 'S2#15 protected list');
    assert.equal(allocationEligible(matchJob(profile({ currentEmployer: 'Acme' }), j, ctx), DEFAULT_MATCH_POLICY), false);
  }
  for (const [name, evidence] of [
    ['Acme', { description: 'Acmeology is hiring', applyEmail: 'hr@acmeology.com' }],
    ['AB', { description: 'AB is hiring', applyEmail: 'hr@ab.com' }],
    ['Gmail', { description: 'Send CV to hr@gmail.com', applyEmail: 'hr@gmail.com' }],
    ['Tanqeeb', { applyEmail: 'hr@jobs.tanqeeb.com' }],
  ] as const) assert.equal(check(profile({ currentEmployer: name }), job({ employer: unnamedEmployer, ...evidence }), 'employer').code, 'employer_unknown');
  const projected = matchJobFromVacancy('evidence', { title: 'Accountant', description: 'Acme is hiring', applyEmail: 'hr@acme.com' });
  assert.equal(projected.description, 'Acme is hiring'); assert.equal(projected.applyEmail, 'hr@acme.com');
  for (const evidence of [{ applyEmail: 'jobs@nileworks.eg' }, { applyUrl: 'https://jobs.nileworks.eg/apply' },
    ...['Hiring for', 'On behalf of', 'لصالح', 'لشركة'].map(prefix => ({ description: prefix + ' Nileworks.' }))]) {
    const agency = job({ employer: { id: 'atlas', nameKeys: ['atlas staffing'], confidential: false }, ...evidence });
    assert.equal(check(profile({ currentEmployer: 'Nileworks' }), agency, 'employer').code, 'current_employer');
    assert.equal(check(profile({ excludedEmployers: ['Nileworks'] }), agency, 'employer').code, 'excluded_employer');
  }
  assert.equal(check(profile({ currentEmployer: 'Acme' }), projected, 'employer').code, 'current_employer');
  for (const id of SANAD_ROLE_IDS) {
    const track = SANAD_ROLES[id].track;
    const p = profile({ track, roleIds: [id] });
    const j = job({ track, roleId: id, title: SANAD_ROLES[id].queryEn });
    assert.ok(parseMatchProfile(p), id);
    assert.equal(check(p, j, 'role').code, 'role_primary', id);
    const result = matchJob(p, j, ctx);
    assert.ok(result.score, id);
    assert.ok(matchReasonsAr(result, p).includes(`نفس تخصصك: ${ROLE_LABEL_AR[id]}`), id);
  }
  assert.deepEqual(parseMatchProfile(profile()), profile());
  for (const patch of [
    { id: '' }, { id: 'a|b' }, { id: 'x'.repeat(129) }, { track: 'other' }, { roleIds: [] },
    { roleIds: ['acc_general', 'acc_general'] }, { roleIds: ['eng_civil'] }, { roleIds: ['bad'] },
    { roleIds: ['acc_general', 'acc_cost', 'acc_audit', 'acc_general', 'acc_cost'] },
    { years: -1 }, { years: 50.1 }, { years: Infinity }, { years: NaN },
    { city: { governorate: 'bad', metro: null } }, { city: { governorate: null, metro: 'bad' } },
    { restrictToGovernorate: 1 }, { gender: 'other' }, { militaryStatus: 'not_done' }, { nationality: 'egyptian' },
    { nationality: 'eg' }, { certificates: ['cma', 'cma'] }, { certificates: ['bad'] },
    { skills: ['excel', 'excel'] }, { skills: ['bad'] }, { certificatesComplete: 'true' },
    { currentEmployer: 'x'.repeat(121) }, { excludedEmployers: Array(21).fill('x') },
    { excludedEmployers: ['x'.repeat(121)] }, { answers: { key: 'yes' } },
    { answers: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`q${i}`, true])) },
  ]) assert.equal(parseMatchProfile({ ...profile(), ...patch }), null, JSON.stringify(patch));
  assert.ok(parseMatchProfile(profile({ years: 0.5, nationality: null, militaryStatus: 'temporary_exemption' })));
  assert.ok(parseMatchProfile(profile({ years: 50, currentEmployer: 'x'.repeat(120), answers: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`q${i}`, false])) })));
  assert.ok(parseMatchProfile(profile({ track: 'engineering', roleIds: ['eng_civil', 'eng_site', 'eng_sales', 'eng_architect'] })));
  assert.equal(parseMatchProfile(null), null);
  console.log('✓ profile schema validates bounds, vocabulary, uniqueness and track');

  assert.deepEqual(evaluateRequirements(profile(), job(), ctx).checks.map((c) => c.id),
    ['job_open', 'requirements_known', 'role', 'location', 'residency', 'gender', 'military', 'nationality', 'experience', 'employer']);
  for (const test of failures) {
    const result = evaluateRequirements(test.p ?? profile(), test.j, ctx);
    const failed = result.checks.find((c) => c.id === test.id);
    assert.equal(failed?.status, 'fail', test.code);
    assert.equal(failed?.code, test.code);
    assert.equal(result.verdict, 'fail');
    assert.equal(scoreMatch(test.p ?? profile(), test.j, result), null);
    assert.ok(exclusionReasonAr(failed!, test.j), `Arabic exclusion: ${test.code}`);
  }
  assert.equal(check(profile(), job({ eligible: false, earliestMs: null }), 'job_open').code, 'job_closed');
  assert.equal(check(profile(), job({ earliestMs: null }), 'job_open').code, 'job_expired');
  // Review round 2, S2#11: a stated deadline closes a fresh vacancy; the deadline still ahead keeps it open.
  assert.equal(check(profile(), job({ validThroughMs: nowMs }), 'job_open').code, 'job_expired');
  assert.equal(check(profile(), job({ validThroughMs: nowMs + DAY }), 'job_open').code, 'open');
  assert.equal(matchJob(profile(), job({ validThroughMs: nowMs - 1 }), { nowMs, policy: DEFAULT_MATCH_POLICY }).freshness.expired, true,
    'reservation and delivery (ledger stillMatches) read the same freshness');
  // Campaign 2026-12-21 title guards must not drop real Egyptian vacancies.
  for (const title of ['Internship Program Supervisor', 'مشرف متدربين', 'English Customer Service – Florida Blue Account – Smart Village',
    'Cashier – Chicago Chicken Maadi', 'New York Life Insurance Sales – Nasr City', 'Looking for Senior Accountant – Nasr City',
    'شركة كبرى looking for Senior Accountant', 'مطلوب محاسب عام - Join our team as Accountant',
    'مطلوب محاسب عام خبرة من 3 إلى 5 سنوات للعمل في شركة مقاولات بمدينة نصر القاهرة بمرتب مجزي',
    'Senior Accountant - Nasr City - Cairo | Full Time | 5-7 Years | Hybrid | Contracting Company']) {
    const r = evaluateRequirements(profile({ years: 8 }), job({ title }), ctx);
    for (const id of ['title', 'seniority']) assert.equal(r.checks.find((c) => c.id === id), undefined, `${id}: ${title}`);
    assert.notEqual(r.checks.find((c) => c.id === 'location')?.code, 'location_abroad', title);
  }
  // A senior band or minimum keeps a trainee-titled role open to an experienced customer.
  assert.equal(evaluateRequirements(profile({ years: 8 }), job({ title: 'Trainee Development Lead', seniority: 'unspecified',
    requirements: requirements({ minYears: 5, maxYears: null }) }), ctx).checks.find((c) => c.id === 'seniority'), undefined);
  console.log('✓ all 17 fail codes block matching and have Arabic exclusion reasons');

  const unknowns: { id: string; code: string; key?: string; p?: SanadMatchProfile; j: SanadMatchJob }[] = [
    { id: 'requirements_known', code: 'not_extracted', j: job({ requirements: null }) },
    { id: 'location', code: 'location_unknown', j: job({ place: { ...job().place, governorate: null, metro: null } }) },
    { id: 'location', code: 'profile_city_unknown', key: 'city', p: profile({ city: { governorate: null, metro: null } }), j: job() },
    { id: 'residency', code: 'profile_city_unknown', key: 'city', p: profile({ city: { governorate: null, metro: 'greater_cairo' } }), j: job({ requirements: requirements({ residency: { governorate: 'cairo', metro: 'greater_cairo', text: 'القاهرة' } }) }) },
    { id: 'gender', code: 'profile_gender_unknown', key: 'gender', p: profile({ gender: null }), j: job({ requirements: requirements({ gender: 'male' }) }) },
    { id: 'military', code: 'profile_military_unknown', key: 'military_status', p: profile({ militaryStatus: null }), j: job({ requirements: requirements({ militaryRequired: true }) }) },
    { id: 'nationality', code: 'profile_nationality_unknown', key: 'nationality', p: profile({ nationality: null }), j: job({ requirements: requirements({ nationalities: ['EG'] }) }) },
    { id: 'experience', code: 'profile_years_unknown', key: 'years', p: profile({ years: null }), j: job() },
    { id: 'certificate', code: 'certificate_unconfirmed', key: 'certificate:cma|cpa', j: job({ requirements: requirements({ certificates: [{ anyOf: ['cpa', 'cma'] }] }) }) },
    { id: 'other', code: 'other_unanswered', key: otherQuestionKey('other', 'شيفت مسائي'), j: job({ requirements: requirements({ other: [{ field: 'other', text: 'شيفت مسائي' }] }) }) },
  ];
  for (const test of unknowns) {
    const c = check(test.p ?? profile(), test.j, test.id);
    assert.equal(c.status, 'unknown', test.code);
    assert.equal(c.code, test.code);
    assert.equal(c.question?.key, test.key);
    if (test.key) {
      assert.equal(c.question?.kind, test.key.startsWith('req:') ? 'job' : 'profile');
      assert.ok(questionAr(c.question!));
    }
    assert.equal(evaluateRequirements(test.p ?? profile(), test.j, ctx).verdict, 'unknown');
  }
  for (const field of ['residency', 'gender', 'nationality', 'experience'] as const) {
    const j = job({ requirements: requirements({ conflicts: [field] }) });
    const r = evaluateRequirements(profile(), j, ctx);
    assert.equal(r.checks.find((c) => c.id === field)?.code, 'conflicting_requirement');
    assert.equal(r.checks.find((c) => c.id === field)?.question, undefined);
    assert.equal(r.verdict, 'unknown');
    assert.equal(r.jobDataMissing, true);
    assert.equal(allocationEligible(matchJob(profile(), j, ctx), ctx.policy), false);
  }
  const unparsed = matchJob(profile(), job({ requirements: null }), ctx);
  assert.equal(previewEligible(unparsed, ctx.policy), true);
  assert.equal(allocationEligible(unparsed, ctx.policy), false);
  assert.equal(unparsed.requirements.jobDataMissing, true);
  assert.deepEqual(unparsed.requirements.checks.map((c) => c.id), ['job_open', 'requirements_known', 'role', 'location', 'employer']);
  console.log('✓ every unknown code, question key, requirement conflict and old-job preview gating');

  const giza = job({ place: { ...job().place, governorate: 'giza' } });
  assert.equal(check(profile(), giza, 'location').code, 'same_metro');
  assert.equal(check(profile({ restrictToGovernorate: true }), giza, 'location').code, 'other_area');
  assert.equal(check(profile(), failures.find((f) => f.code === 'other_area')!.j, 'location').code, 'other_area');
  assert.equal(check(profile(), failures.find((f) => f.code === 'location_abroad')!.j, 'location').code, 'location_abroad');
  const unknownPlace = job({ place: { ...job().place, governorate: null, metro: null } });
  assert.equal(previewEligible(matchJob(profile(), unknownPlace, ctx), ctx.policy), false);
  assert.equal(check(profile({ city: { governorate: 'sharqia', metro: null } }), job({ place: { ...job().place, governorate: 'sharqia', metro: null } }), 'location').code, 'same_governorate');
  const metroResidency = job({ requirements: requirements({ residency: { governorate: null, metro: 'greater_cairo', text: 'القاهرة الكبرى' } }) });
  assert.equal(check(profile(), metroResidency, 'residency').code, 'residency_ok');
  const qalyubiaResidency = check(profile({ city: { governorate: 'qalyubia', metro: null } }), metroResidency, 'residency');
  assert.equal(qalyubiaResidency.status, 'unknown');
  assert.equal(qalyubiaResidency.code, 'profile_city_unknown');
  assert.equal(qalyubiaResidency.question?.key, 'city');
  for (const city of ['العبور', 'Obour', 'شبرا الخيمة', 'Shubra El Kheima', 'بنها', 'Benha']) {
    const place = resolvePlace(city);
    const benha = city === 'بنها' || city === 'Benha';
    assert.equal(place.governorate, 'qalyubia', city);
    assert.equal(place.metro, benha ? null : 'greater_cairo', city);
    const residency = check(profile({ city: { governorate: place.governorate, metro: place.metro } }), metroResidency, 'residency');
    assert.equal(residency.status, benha ? 'unknown' : 'pass', city);
    assert.equal(residency.code, benha ? 'profile_city_unknown' : 'residency_ok', city);
    assert.equal(residency.question?.key, benha ? 'city' : undefined, city);
  }
  console.log('✓ residency: Qalyubia without metro and Benha unknown; Obour/Shubra El Kheima in Greater Cairo');
  for (const governorate of ['cairo', 'giza'] as const) {
    const residency = check(profile({ city: { governorate, metro: null } }), metroResidency, 'residency');
    assert.equal(residency.code, 'residency_ok');
    assert.equal(residency.question, undefined);
  }
  const alexResidency = job({ requirements: requirements({ residency: { governorate: null, metro: 'alexandria', text: 'الإسكندرية' } }) });
  assert.equal(check(profile({ city: { governorate: 'alexandria', metro: null } }), alexResidency, 'residency').code, 'residency_ok');
  assert.equal(check(profile({ city: { governorate: 'alexandria', metro: null } }), metroResidency, 'residency').code, 'residency_mismatch');
  assert.equal(check(profile({ city: { governorate: 'sharqia', metro: null } }), metroResidency, 'residency').code, 'profile_city_unknown');
  assert.equal(check(profile({ city: { governorate: 'cairo', metro: 'alexandria' } }), metroResidency, 'residency').code, 'residency_mismatch');
  assert.equal(check(profile(), job({ requirements: requirements({ residency: { governorate: 'cairo', metro: null, text: 'القاهرة' } }) }), 'residency').code, 'residency_ok');
  console.log('✓ X8 metro commute, governorate restriction and residency comparison');

  for (const [years, code] of [[2, 'experience_near_min'], [1.9, 'experience_below_min'], [3, 'experience_in_range'],
    [5, 'experience_in_range'], [8, 'experience_above_range'], [8.1, 'experience_above_max']] as const) {
    assert.equal(check(profile({ years }), job(), 'experience').code, code);
  }
  assert.equal(check(profile({ years: 0 }), job({ requirements: requirements({ minYears: null, maxYears: 5 }) }), 'experience').code, 'experience_in_range');
  assert.equal(check(profile({ years: 50 }), job({ requirements: requirements({ minYears: 3, maxYears: null }) }), 'experience').code, 'experience_in_range');
  assert.equal(check(profile({ years: null }), job({ requirements: requirements({ minYears: null, maxYears: null }) }), 'experience').code, 'not_required');
  const militaryJob = job({ requirements: requirements({ militaryRequired: true }) });
  for (const militaryStatus of ['completed', 'exempted', 'not_applicable'] as const) {
    assert.equal(check(profile({ militaryStatus }), militaryJob, 'military').code, 'military_ok');
  }
  for (const militaryStatus of ['postponed', 'temporary_exemption'] as const) {
    assert.equal(check(profile({ militaryStatus }), militaryJob, 'military').code, 'military_not_done');
  }
  assert.equal(check(profile({ gender: 'female', militaryStatus: null }), militaryJob, 'military').code, 'not_applicable');
  assert.equal(check(profile(), job({ requirements: requirements({ nationalities: ['SA', 'EG'], gender: 'male' }) }), 'nationality').code, 'nationality_ok');
  assert.equal(check(profile(), job({ requirements: requirements({ gender: 'male' }) }), 'gender').code, 'gender_ok');
  console.log('✓ inclusive experience tolerances, military statuses and nationality/gender passes');

  for (const [years, allocation] of [[2, false], [2.5, false], [3, true], [5, true], [7, false]] as const) {
    const result = matchJob(profile({ years }), job(), ctx);
    assert.equal(previewEligible(result, ctx.policy), true);
    assert.equal(allocationEligible(result, ctx.policy), allocation);
    assert.equal(rankJobsForProfile(profile({ years }), [job()], { ...ctx, mode: 'preview' }).length, 1);
    assert.equal(rankJobsForProfile(profile({ years }), [job()], { ...ctx, mode: 'allocation' }).length, Number(allocation));
    assert.equal(rankProfilesForJob(job(), [profile({ years })], ctx).length, Number(allocation));
  }
  console.log('✓ preview retains experience tolerances; allocation requires both stated bounds');

  const certJob = job({ requirements: requirements({ certificates: [{ anyOf: ['cpa', 'cma'] }] }) });
  const certKey = 'certificate:cma|cpa';
  assert.equal(certificateQuestionKey(['cpa', 'cma', 'cma']), certKey);
  assert.equal(check(profile({ certificates: ['cpa'] }), certJob, 'certificate').code, 'certificate_held');
  assert.equal(check(profile({ certificates: ['cma'], answers: { [certKey]: false } }), certJob, 'certificate').code, 'certificate_held');
  assert.equal(check(profile({ answers: { [certKey]: true }, certificatesComplete: true }), certJob, 'certificate').code, 'certificate_confirmed');
  assert.equal(check(profile({ answers: { [certKey]: false } }), certJob, 'certificate').code, 'certificate_missing');
  assert.equal(check(profile({ certificatesComplete: true }), certJob, 'certificate').code, 'certificate_missing');
  assert.equal(check(profile(), certJob, 'certificate').question?.text, 'cma|cpa');
  const text = '  خِبْرة في الإدارة  ';
  const key = otherQuestionKey('other', text);
  assert.equal(key, `req:${createHash('sha256').update(`other\n${normalizeText(text)}`).digest('hex').slice(0, 12)}`);
  assert.equal(key, otherQuestionKey('other', 'خبره في الاداره'));
  assert.notEqual(key, otherQuestionKey('residency', text));
  const otherJob = job({ requirements: requirements({ other: [{ field: 'other', text }] }) });
  assert.equal(check(profile({ answers: { [key]: true } }), otherJob, 'other').code, 'other_confirmed');
  assert.equal(check(profile({ answers: { [key]: false } }), otherJob, 'other').code, 'other_unmet');
  assert.equal(check(profile(), otherJob, 'other').question?.text, text);
  const allQuestions = evaluateRequirements(profile({ years: null, gender: null, militaryStatus: null, nationality: null,
    city: { governorate: null, metro: null } }), job({ requirements: requirements({
    residency: { governorate: 'cairo', metro: null, text: 'القاهرة' }, gender: 'male', militaryRequired: true, nationalities: ['EG'],
    certificates: [{ anyOf: ['cpa', 'cma'] }, { anyOf: ['cma', 'cpa'] }, { anyOf: ['pmp'] }],
    other: [{ field: 'other', text: 'شيفت' }, { field: 'other', text: 'شيفت' }, { field: 'other', text: 'سفر' }],
  }) }), ctx);
  assert.deepEqual(allQuestions.questions.map((q) => q.key), ['years', 'city', 'gender', 'military_status', 'nationality',
    certKey, 'certificate:pmp', otherQuestionKey('other', 'شيفت'), otherQuestionKey('other', 'سفر')]);
  assert.equal(allQuestions.jobDataMissing, false);
  console.log('✓ certificate any-of/answers/completeness, stable other keys and ordered deduplicated questions');

  assert.equal(check(profile({ currentEmployer: 'ACME Company LLC' }), job(), 'employer').code, 'current_employer');
  assert.equal(check(profile({ currentEmployer: 'Acme' }), job({ employer: { ...job().employer, nameKeys: ['international acme egypt'] } }), 'employer').code, 'current_employer');
  assert.equal(check(profile({ currentEmployer: 'International Acme Egypt' }), job(), 'employer').code, 'current_employer');
  assert.equal(check(profile({ currentEmployer: 'abc' }), job({ employer: { ...job().employer, nameKeys: ['abc egypt'] } }), 'employer').code, 'current_employer');
  assert.equal(check(profile({ currentEmployer: 'abc' }), job({ employer: { ...job().employer, nameKeys: ['abc'] } }), 'employer').code, 'current_employer');
  assert.equal(check(profile({ currentEmployer: 'Acme' }), job({ employer: { ...job().employer, nameKeys: ['acmetech'] } }), 'employer').code, 'employer_ok');
  assert.equal(check(profile({ excludedEmployers: ['Acme'] }), job({ employer: { ...job().employer, nameKeys: ['acme egypt'] } }), 'employer').code, 'excluded_employer');
  assert.equal(check(profile({ currentEmployer: 'Acme', excludedEmployers: ['Acme'] }), job(), 'employer').code, 'current_employer');
  for (const [currentEmployer, nameKey, code] of [
    ['PwC', 'pwc egypt', 'current_employer'], ['EY', 'ey egypt', 'current_employer'],
    ['Contracting Company', 'hassan allam contracting', 'employer_ok'],
    ['Banque Misr', 'misr insurance', 'employer_ok'], ['Misr', 'misr', 'current_employer'],
    ['Orascom', 'orascom construction', 'current_employer'],
    ['Global Egypt', 'acme global egypt', 'employer_ok'], ['المصرية', 'acme مصريه', 'employer_ok'],
    ['الشرق الأوسط', 'acme شرق اوسط', 'employer_ok'], ['X', 'x egypt', 'employer_ok'],
    ['PwC Egypt', 'pwc', 'current_employer'], ['PwC', 'pwcegypt', 'employer_ok'],
  ] as const) {
    assert.equal(check(profile({ currentEmployer }), job({ employer: { ...job().employer, nameKeys: [nameKey] } }), 'employer').code, code,
      `${currentEmployer} vs ${nameKey}`);
  }
  assert.equal(check(profile({ excludedEmployers: ['EY'] }), job({ employer: { ...job().employer, nameKeys: ['ey egypt'] } }), 'employer').code, 'excluded_employer');
  const confidential = matchJob(profile({ currentEmployer: 'Acme' }), job({ employer: { id: null, nameKeys: [], confidential: true } }), ctx);
  assert.equal(confidential.requirements.verdict, 'pass');
  assert.equal(confidential.requirements.checks.at(-1)?.code, 'employer_unknown');
  assert.deepEqual(confidential.requirements.approval, ['confidential_employer']);
  assert.equal(allocationEligible(confidential, ctx.policy), true);
  console.log('✓ employer exact/whole-word/short-key exclusions and confidential approval');

  const perfect = matchJob(profile(), job(), ctx);
  assert.equal(perfect.score?.score, 100);
  assert.deepEqual(perfect.score?.components.map((c) => [c.id, c.points, c.max]),
    [['role', 35, 35], ['experience', 30, 30], ['location', 15, 15], ['skills', 20, 20]]);
  const points = (p: SanadMatchProfile, j: SanadMatchJob, id: string) => matchJob(p, j, ctx).score?.components.find((c) => c.id === id);
  assert.ok(perfect.score!.score > matchJob(profile(), job({ roleId: 'acc_cost' }), ctx).score!.score);
  assert.equal(points(profile(), job({ roleId: 'acc_audit' }), 'role')?.points, 22);
  assert.equal(points(profile({ track: 'engineering', roleIds: ['eng_civil', 'eng_site', 'eng_sales', 'eng_architect'] }),
    job({ roleId: 'eng_architect', track: 'engineering' }), 'role')?.points, 18);
  assert.ok(points(profile(), job(), 'experience')!.points > points(profile({ years: 2 }), job(), 'experience')!.points);
  assert.equal(points(profile({ years: 8 }), job(), 'experience')?.points, 18);
  assert.equal(points(profile({ years: null }), job(), 'experience')?.code, 'years_unknown');
  assert.ok(points(profile(), job(), 'location')!.points > points(profile(), giza, 'location')!.points);
  for (const [seniority, expected, code] of [
    ['unspecified', 20, 'band_unspecified'], ['mid_3_5', 26, 'band_match'], ['junior_1_3', 16, 'band_adjacent'], ['fresh_grad', 6, 'band_far'],
  ] as const) {
    const c = points(profile(), job({ seniority, requirements: requirements({ minYears: null, maxYears: null }) }), 'experience');
    assert.equal(c?.points, expected); assert.equal(c?.code, code);
  }
  assert.equal(points(profile(), job({ requirements: requirements({ conflicts: ['experience'] }) }), 'experience')?.code, 'band_match');
  assert.equal(points(profile(), job({ skills: [] }), 'skills')?.points, 12);
  assert.equal(points(profile(), job({ skills: [] }), 'skills')?.code, 'skills_not_listed');
  const certScore = points(profile({ skills: ['excel'], certificates: ['cma'] }), job({ skills: ['excel', 'excel'],
    requirements: requirements({ preferredCertificates: ['cma', 'cma'] }) }), 'skills');
  assert.deepEqual(certScore?.detail, { covered: 2, listed: 2 });
  assert.equal(certScore?.points, 20);
  assert.equal(points(profile({ skills: ['odoo'] }), job({ skills: ['odoo', 'excel', 'tax'] }), 'skills')?.points, 7);
  const capped = points(profile({ skills: ['odoo', 'sap', 'oracle', 'excel', 'tax'] }), job({ skills: ['odoo', 'sap', 'oracle', 'excel', 'tax'] }), 'skills');
  assert.equal(capped?.points, 20);
  assert.deepEqual(capped?.detail, { covered: 5, listed: 5 });
  for (const years of [null, 0, 2, 3, 4.5, 5, 8, 50]) for (const skills of [[], ['excel'] as const, SANAD_SKILL_IDS]) {
    const r = matchJob(profile({ years, skills: [...skills] }), job(), ctx);
    if (r.score) assert.ok(Number.isInteger(r.score.score) && r.score.score >= 0 && r.score.score <= 100);
  }
  console.log('✓ integer 0–100 score, perfect match, role/experience/location ordering and skill coverage');

  let seed = 4321;
  const shuffle = <T>(items: readonly T[]): T[] => {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i--) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const j = Math.floor(seed / 0x100000000 * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };
  const jobs = Array.from({ length: 6 }, (_, i) => job({ vacancyId: `equal-${i}` }));
  jobs.push(job({ vacancyId: 'stale', earliestMs: nowMs - 6 * DAY }), job({ vacancyId: 'unknown', requirements: null }),
    job({ vacancyId: 'newer', earliestMs: nowMs }), job({ vacancyId: 'secondary', roleId: 'acc_cost' }),
    job({ vacancyId: 'blocked', eligible: false }));
  const ids = (results: MatchResult[]) => results.map((r) => r.vacancyId);
  for (const mode of ['preview', 'allocation'] as const) {
    const expected = ids(rankJobsForProfile(profile(), jobs, { ...ctx, mode }));
    assert.ok(expected.length >= 8);
    for (let i = 0; i < 60; i++) assert.deepEqual(ids(rankJobsForProfile(profile(), shuffle(jobs), { ...ctx, mode })), expected);
    assert.throws(() => rankJobsForProfile(profile(), [jobs[0], jobs[0]], { ...ctx, mode }), /duplicate vacancyId/);
  }
  const preview = rankJobsForProfile(profile(), jobs, { ...ctx, mode: 'preview' });
  assert.equal(preview.at(-1)?.vacancyId, 'unknown');
  assert.ok(ids(preview).indexOf('secondary') < ids(preview).indexOf('stale'), 'fresh precedes higher scoring stale');
  assert.equal(preview[0].vacancyId, 'newer');
  const equals = preview.filter((r) => r.vacancyId.startsWith('equal-'));
  assert.deepEqual(equals.map((r) => r.tieBreak), equals.map((r) => r.tieBreak).sort());
  assert.equal(equals[0].tieBreak, createHash('sha256').update(`${equals[0].vacancyId}|customer-1`).digest('hex'));
  assert.equal(preview.find((r) => r.vacancyId === 'stale')?.freshness.fresh, false);
  const profiles = Array.from({ length: 8 }, (_, i) => profile({ id: `p-${i}` }));
  profiles.push(profile({ id: 'secondary', roleIds: ['acc_cost', 'acc_general'] }), profile({ id: 'unknown', years: null }));
  const ranked = rankProfilesForJob(job(), profiles, ctx);
  assert.equal(ranked.length, 9);
  for (let i = 0; i < 60; i++) assert.deepEqual(rankProfilesForJob(job(), shuffle(profiles), ctx).map((r) => r.profileId), ranked.map((r) => r.profileId));
  assert.deepEqual(ranked.slice(0, 8).map((r) => r.tieBreak), ranked.slice(0, 8).map((r) => r.tieBreak).sort());
  assert.equal(ranked.at(-1)?.profileId, 'secondary');
  assert.throws(() => rankProfilesForJob(job(), [profiles[0], profiles[0]], ctx), /duplicate profile id/);
  assert.equal(allocationEligible(matchJob(profile(), job({ ambiguousIdentity: true }), ctx), ctx.policy), false);
  assert.equal(previewEligible(matchJob(profile(), job({ ambiguousIdentity: true }), ctx), ctx.policy), true);
  const threshold = { ...DEFAULT_MATCH_POLICY, minScore: 95 };
  assert.equal(previewEligible(matchJob(profile({ skills: [] }), job(), ctx), threshold), false);
  assert.equal(allocationEligible(matchJob(profile({ skills: [] }), job(), ctx), threshold), false);
  const snapshots = structuredClone({ jobs, profiles });
  const realNow = Date.now;
  try {
    Date.now = () => { throw new Error('matching must use ctx.nowMs'); };
    rankJobsForProfile(profile(), jobs, { ...ctx, mode: 'preview' });
    rankProfilesForJob(job(), profiles, ctx);
  } finally { Date.now = realNow; }
  assert.deepEqual({ jobs, profiles }, snapshots);
  const holidayJob = job({ earliestMs: nowMs - 6 * DAY });
  assert.equal(matchJob(profile(), holidayJob, { ...ctx, holidays: new Set(['2026-11-17', '2026-11-18', '2026-11-19', '2026-11-22', '2026-11-23']) }).freshness.fresh, true);
  console.log('✓ 60 seeded shuffles per rank/mode, ties, freshness, preview verdict priority, duplicates and purity');

  for (const doc of [null, undefined, [], 'bad', {}, { minScore: 60.1, autopilotMinScore: '90' }, { minScore: NaN, autopilotMinScore: Infinity }]) {
    assert.deepEqual(resolveMatchPolicy(doc), DEFAULT_MATCH_POLICY);
  }
  assert.equal(resolveMatchPolicy({ minScore: 1 }).minScore, 50);
  assert.equal(resolveMatchPolicy({ minScore: 999, autopilotMinScore: 1 }).minScore, 95);
  assert.equal(resolveMatchPolicy({ minScore: 999, autopilotMinScore: 1 }).autopilotMinScore, 95);
  assert.equal(resolveMatchPolicy({ autopilotMinScore: 999 }).autopilotMinScore, 100);
  assert.equal(resolveMatchPolicy({ minScore: 70, autopilotMinScore: 80.5 }).autopilotMinScore, 80);
  assert.equal(resolveMatchPolicy({ minScore: '70', autopilotMinScore: 92 }).minScore, 60);
  assert.deepEqual(resolveMatchPolicy({ version: 'bad', yearsBelowMinTolerance: 99, yearsAboveMaxTolerance: 99 }), DEFAULT_MATCH_POLICY);
  let reads = 0;
  const fakeDb = (exists: boolean, data: unknown, fail = false) => ({ doc(path: string) {
    assert.equal(path, SANAD_MATCH_CONFIG_DOC);
    return { async get() { reads++; if (fail) throw new Error('read failed'); return { exists, data: () => data }; } };
  } }) as unknown as Firestore;
  assert.equal((await loadMatchPolicy(fakeDb(true, { minScore: 72 }))).minScore, 72);
  assert.equal(reads, 1);
  assert.deepEqual(await loadMatchPolicy(fakeDb(false, null)), DEFAULT_MATCH_POLICY);
  assert.equal(reads, 2);
  const originalWarn = sanadLog.warn;
  let warnings = 0;
  try {
    sanadLog.warn = () => { warnings++; };
    assert.deepEqual(await loadMatchPolicy(fakeDb(false, null, true)), DEFAULT_MATCH_POLICY);
  } finally { sanadLog.warn = originalWarn; }
  assert.equal(reads, 3); assert.equal(warnings, 1);
  console.log('✓ policy clamps, malformed defaults, fixed tolerances and single-read fallback');

  const old = matchJobFromVacancy('old', { title: 'محاسب', roleId: 'acc_general', track: 'engineering', governorate: 'cairo', metro: 'greater_cairo', earliestMs: nowMs, eligible: true });
  assert.equal(old.requirements, null); assert.equal(old.employer.confidential, true); assert.equal(old.ambiguousIdentity, true);
  assert.equal(old.track, 'accounting'); assert.deepEqual(old.skills, []);
  assert.equal(previewEligible(matchJob(profile(), old, ctx), ctx.policy), true);
  assert.equal(allocationEligible(matchJob(profile(), old, ctx), ctx.policy), false);
  const bad = matchJobFromVacancy('bad', { title: 4, roleId: 'bad', track: 'accounting', governorate: 'bad', metro: 'bad',
    seniority: 'bad', earliestMs: Infinity, eligible: 'true', eligibleEmail: 1, eligibleKit: null,
    requirements: { gender: 'male' }, skills: ['excel', 'odoo', 'excel', 'bad', null], nonEgypt: 'true', placeConflict: 1,
    employerId: 4, employerNameKeys: ['zeta', 'acme', '', '  ', 'x'.repeat(201), 3], confidential: true, ambiguousIdentity: 0,
  }, { names: ['beta', 'acme', null] });
  assert.equal(bad.roleId, null); assert.equal(bad.track, null); assert.equal(bad.title, '');
  assert.deepEqual(bad.place, { governorate: null, metro: null, nonEgypt: false, conflict: false });
  assert.equal(bad.seniority, 'unspecified'); assert.equal(bad.earliestMs, null);
  assert.equal(bad.eligible, false); assert.equal(bad.eligibleEmail, false); assert.equal(bad.eligibleKit, false);
  assert.equal(bad.requirements, null); assert.equal(bad.ambiguousIdentity, true); assert.equal(bad.employer.id, null);
  assert.deepEqual(bad.skills, ['odoo', 'excel']);
  assert.deepEqual(bad.employer.nameKeys, ['acme', 'beta', 'zeta']); assert.equal(bad.employer.confidential, false);
  const valid = matchJobFromVacancy('new', { roleId: 'eng_civil', requirements: requirements(), ambiguousIdentity: false,
    eligible: true, eligibleEmail: true, eligibleKit: true, nonEgypt: true, placeConflict: true, earliestMs: nowMs,
    seniority: 'senior_5_plus', employerId: 'id' });
  assert.deepEqual(valid.requirements, requirements()); assert.equal(valid.track, 'engineering'); assert.equal(valid.ambiguousIdentity, false);
  assert.equal(valid.place.nonEgypt, true); assert.equal(valid.place.conflict, true);
  assert.equal(valid.eligibleEmail, true); assert.equal(valid.eligibleKit, true);
  assert.equal(valid.seniority, 'senior_5_plus'); assert.equal(valid.employer.id, 'id');
  console.log('✓ defensive old/new vacancy adapter, invalid fields and merged employer names');

  for (const [n, text] of [[0, 'أقل من سنة'], [0.4, 'أقل من سنة'], [0.5, '6 شهور'], [0.6, '6 شهور'],
    [1, 'سنة'], [1.6, 'سنة ونص'], [2, 'سنتين'], [2.5, 'سنتين ونص'], [3, '3 سنين'], [6, '6 سنين'],
    [6.49, '6 سنين'], [6.5, '6 سنين ونص'], [10, '10 سنين'], [10.6, '10 سنين ونص'], [11, '11 سنة'],
    [11.5, '11 سنة ونص'], [20, '20 سنة']] as const) assert.equal(formatYearsAr(n), text);
  assert.deepEqual(matchReasonsAr(perfect, profile()), ['نفس تخصصك: محاسب', 'خبرتك 4 سنين والمطلوب 3–5 سنين', 'طالبين Odoo، Excel، الضرائب وده عندك']);
  assert.deepEqual(matchReasonsAr(perfect, profile(), 4).at(-1), 'في القاهرة');
  assert.deepEqual(matchReasonsAr(perfect, profile(), 0), []);
  assert.deepEqual(matchReasonsAr(matchJob(profile(), giza, ctx), profile(), 4).at(-1), 'في القاهرة الكبرى (الجيزة)');
  assert.equal(matchReasonsAr(matchJob(profile(), job({ roleId: 'acc_cost' }), ctx), profile(), 1)[0], 'قريبة من تخصصك: محاسب تكاليف');
  assert.ok(matchReasonsAr(matchJob(profile(), job({ requirements: requirements({ minYears: null, maxYears: null }) }), ctx), profile()).includes('مناسبة لمستوى خبرتك'));
  assert.ok(matchReasonsAr(matchJob(profile(), job({ requirements: requirements({ maxYears: null }) }), ctx), profile()).includes('خبرتك 4 سنين والمطلوب 3+ سنين'));
  assert.ok(matchReasonsAr(matchJob(profile(), job({ requirements: requirements({ minYears: null }) }), ctx), profile()).includes('خبرتك 4 سنين والمطلوب لحد 5 سنين'));
  for (const [minYears, maxYears, years, text] of [
    [3, 5, 4, 'خبرتك 4 سنين والمطلوب 3–5 سنين'],
    [11, 15, 12, 'خبرتك 12 سنة والمطلوب 11–15 سنة'],
    [12, null, 12, 'خبرتك 12 سنة والمطلوب 12+ سنة'],
    [5, null, 5, 'خبرتك 5 سنين والمطلوب 5+ سنين'],
    [5, null, 6.5, 'خبرتك 6 سنين ونص والمطلوب 5+ سنين'],
    [9, 11, 10, 'خبرتك 10 سنين والمطلوب 9–11 سنة'],
  ] as const) {
    const p = profile({ years });
    const j = job({ requirements: requirements({ minYears, maxYears }) });
    assert.equal(matchReasonsAr(matchJob(p, j, ctx), p)[1], text);
  }
  const freshProfile = profile({ years: 0 });
  assert.deepEqual(matchReasonsAr(matchJob(freshProfile, job({ requirements: requirements({ minYears: 0, maxYears: null }) }), ctx), freshProfile),
    ['نفس تخصصك: محاسب', 'طالبين Odoo، Excel، الضرائب وده عندك', 'في القاهرة']);
  for (const [maxYears, range] of [[1, 'سنة'], [2, 'سنتين'], [5, '5 سنين']] as const) {
    assert.deepEqual(matchReasonsAr(matchJob(freshProfile, job({ requirements: requirements({ minYears: 0, maxYears }) }), ctx), freshProfile),
      ['نفس تخصصك: محاسب', `خبرتك أقل من سنة والمطلوب لحد ${range}`, 'طالبين Odoo، Excel، الضرائب وده عندك']);
  }
  assert.equal(exclusionReasonAr(check(profile(), certJob, 'certificate'), certJob), null);
  assert.equal(exclusionReasonAr(check(profile({ certificatesComplete: true }), certJob, 'certificate'), certJob), 'طالبين CMA أو CPA');
  assert.equal(exclusionReasonAr(check(profile({ answers: { [key]: false } }), otherJob, 'other'), otherJob), `طالبين: ${text}`);
  assert.equal(exclusionReasonAr({ id: 'other', status: 'fail', code: 'unknown' }, job()), null);
  assert.equal(questionAr({ key: 'years', kind: 'profile' }), 'حضرتك خبرتك كام سنة في المجال؟');
  assert.equal(questionAr({ key: certKey, kind: 'profile' }), 'معاك CMA أو CPA؟ 1 أيوه 2 لأ');
  assert.equal(questionAr({ key, kind: 'job', text }), `الإعلان طالب «${text}» — ينطبق عليك؟ 1 أيوه 2 لأ`);
  assert.deepEqual(questionAr({ key: 'military_status', kind: 'profile' }).split('\n'), [
    'موقفك من التجنيد إيه؟',
    '1️⃣ أدّيت الخدمة',
    '2️⃣ معفي',
    '3️⃣ إعفاء مؤقت',
    '4️⃣ مؤجل',
    '5️⃣ مش منطبق عليّا',
  ]);
  for (const key of ['city', 'gender', 'nationality']) assert.ok(questionAr({ key, kind: 'profile' }));
  assert.deepEqual(Object.keys(SKILL_LABEL).sort(), [...SANAD_SKILL_IDS].sort());
  assert.deepEqual(Object.keys(CERTIFICATE_LABEL_AR).sort(), [...SANAD_CERTIFICATE_IDS].sort());
  console.log('✓ exact Egyptian Arabic reasons, every fail/question, year formatting and complete labels');
}

main().catch(err => { console.error(err); process.exitCode = 1; });
