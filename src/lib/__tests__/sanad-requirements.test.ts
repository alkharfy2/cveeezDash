import './sanad-test-guard';
import assert from 'node:assert/strict';
import { normalizeText } from '../funnel/arabic';
import { GOVERNORATE_ALIASES, GOVERNORATE_IDS, resolvePlace } from '../sanad/jobs/places';
import { extractCertificateMentions, extractJobRequirements, extractSkills, mapNationality, mergeParsedRequirements, unionRequirements } from '../sanad/jobs/requirements-extract';
import { JobRequirementsSchema, REQUIREMENTS_EXTRACT_VERSION, SANAD_CERTIFICATE_IDS, SANAD_TEXT_SKILL_IDS, type JobRequirements } from '../sanad/jobs/vocab';
import { aggregateMembers, type VacancyMember } from '../sanad/jobs/store';
import { matchJobFromVacancy } from '../sanad/match/job';
import { DEFAULT_MATCH_POLICY } from '../sanad/match/policy';
import { evaluateRequirements } from '../sanad/match/requirements';
import type { SanadMatchProfile } from '../sanad/match/types';

function gluedArabicProcliticsMatchLatinSkills() {
  for (const prefix of ['و', 'ب', 'ل', 'ف', 'ك']) {
    for (const [text, id] of [['SAP', 'sap'], ['Power BI', 'power_bi'], ['Excel', 'excel'], ['AutoCAD', 'autocad']] as const) {
      assert.deepEqual(extractSkills(`${prefix}${text}`), [id], `glued Arabic proclitic: ${prefix}${text}`);
    }
    // SQL has no canonical skill id in this vocabulary; tokenization must not add one.
    assert.deepEqual(extractSkills(`${prefix}SQL`), [], 'SQL vocabulary stays unchanged');
  }
  assert.deepEqual(extractSkills('بشتغل على Excel وSAP، وPower BI، بExcel، لSAP، فAutoCAD'),
    ['sap', 'excel', 'power_bi', 'autocad'], 'mixed Arabic/Latin list keeps canonical order and deduplication');
  for (const text of ['مSAP', 'وبSAP', 'fooوSAP']) {
    assert.deepEqual(extractSkills(text), [], `only one leading Arabic proclitic: ${text}`);
  }
  assert.deepEqual(extractSkills('خبرة في اكسل ويفضل ساب، معايير المحاسبة الدولية مطلوبة'),
    ['sap', 'excel', 'ifrs'], 'pure Arabic skill tokenization stays unchanged');
  const arabicCues = extractJobRequirements('', 'يشترط رخصة قيادة ويفضل سيارة خاصة');
  assert.deepEqual(arabicCues.certificates, [{ anyOf: ['driving_license'] }], 'pure Arabic required cue stays unchanged');
  assert.deepEqual(arabicCues.preferredCertificates, ['own_car'], 'ويفضل stays intact as a preferred cue');
  console.log('✓ gluedArabicProcliticsMatchLatinSkills: five prefixes, multiword skills, narrow boundaries and pure Arabic cues');
}

async function main() {
  // Stage 2 #5: occupational title modifiers, with prose/product guards retained.
  for (const [title, gender] of [
    ['Female Accountant', 'female'], ['Accountant (Female)', 'female'], ['Receptionist - Male', 'male'],
    ['محاسبة بنات', 'female'], ['مطلوب محاسب شباب', 'male'],
  ] as const) assert.equal(extractJobRequirements(title, '').gender, gender, title);
  for (const title of ["Women's Wear Sales", 'Ladies Fashion Store Manager', "Men's Clothing Accountant"]) {
    assert.equal(extractJobRequirements(title, '').gender, null, title);
  }
  assert.equal(extractJobRequirements('Accountant', 'Female accountant in our team manages invoices.').gender, null,
    'weak occupation adjacency applies only to the title');
  // Review round 2, S2#9: a modifier alone in its own title segment, «X only» nationalities and «الجيش» wording.
  for (const [title, gender] of [['Accountant (Female) Cairo', 'female'], ['Accountant - Female - Cairo', 'female'],
    ['Receptionist [Male] Giza', 'male']] as const) assert.equal(extractJobRequirements(title, '').gender, gender, title);
  for (const title of ["Accountant (Women's Wear) Cairo", 'Sales - Ladies Fashion - Cairo']) {
    assert.equal(extractJobRequirements(title, '').gender, null, title);
  }
  for (const [text, codes] of [['Sudanese only', ['SD']], ['للسوريين فقط', ['SY']], ['سودانيين فقط', ['SD']],
    ['Egyptian or Jordanian only', ['EG', 'JO']], ['only Syrians', ['SY']]] as const) {
    assert.deepEqual(extractJobRequirements('Accountant', text).nationalities, [...codes], text);
  }
  for (const text of ['للخريجين فقط', 'Dokki only', 'English only', 'Arabic only', 'خبرة في السوق المصري فقط']) {
    const r = extractJobRequirements('Accountant', text);
    assert.equal(r.nationalities, null, text); assert.deepEqual(r.other.filter(o => o.field === 'nationality'), [], text);
  }
  for (const text of ['يشترط إنهاء الجيش أو الإعفاء منه', 'معفى من الجيش', 'الموقف من الجيش: منتهي']) {
    assert.equal(extractJobRequirements('Accountant', text).militaryRequired, true, text);
  }
  for (const text of ['لا يشترط إنهاء الجيش', 'يفضل ضباط متقاعدين من الجيش']) {
    assert.equal(extractJobRequirements('Accountant', text).militaryRequired, false, text);
  }
  const cases: [string, Partial<JobRequirements>][] = [
    // Round 3: local certificate cues, shared OR negation, company years and alternative routes.
    ['Required: driving license, own car preferred.', { certificates: [{ anyOf: ['driving_license'] }], preferredCertificates: ['own_car'] }],
    ['يشترط رخصة قيادة ويفضل سيارة خاصة', { certificates: [{ anyOf: ['driving_license'] }], preferredCertificates: ['own_car'] }],
    ['CMA or CPA not required', { certificates: [], preferredCertificates: [] }],
    ['لا يشترط CMA او CPA', { certificates: [], preferredCertificates: [] }],
    ['An established construction company with 20 years of experience is hiring an accountant.\nMinimum 3 years experience required.', { minYears: 3, maxYears: null }],
    ['شركة مقاولات لها خبرة 25 عاما تطلب محاسب خبرة 3 سنوات', { minYears: 3, maxYears: null }],
    ['At least 2 years experience in an audit firm or 3 years experience in an accounting department.', { minYears: 2, maxYears: null }],
    ['CMA required, CPA preferred, ACCA required', { certificates: [{ anyOf: ['acca'] }, { anyOf: ['cma'] }], preferredCertificates: ['cpa'] }],
    ['CMA and CPA not required', { certificates: [{ anyOf: ['cma'] }], preferredCertificates: [] }],
    ['CMA required or CPA not required', { certificates: [{ anyOf: ['cma'] }], preferredCertificates: [] }],
    ['Preferred: CMA or CPA not required', { certificates: [], preferredCertificates: ['cma'] }],
    ['CMA, CPA or ACCA optional', { certificates: [], preferredCertificates: [] }],
    ['Maximum 3 years experience or maximum 5 years experience', { minYears: null, maxYears: 5 }],
    ['Maximum 3 years experience. Maximum 5 years experience', { minYears: null, maxYears: 3 }],
    ['2-3 years experience or 4-5 years experience', { minYears: 2, maxYears: 5 }],
    ['2 years experience or 3 years experience. Minimum 4 years experience', { minYears: 4, maxYears: null }],
    ['2 years experience or 3 years experience and 5 years experience', { minYears: 5, maxYears: null }],
    ['3 years or more experience, minimum 5 years experience', { minYears: 5, maxYears: null }],
    // Follow-up: field headings, qualification-local negation, whole-run cues and strict bounds.
    ['Preferred qualifications:\n- CMA\nRequired experience:\n- At least 5 years in accounting.',
      { minYears: 5, preferredCertificates: ['cma'], certificates: [] }],
    ['CMA required and CPA optional', { certificates: [{ anyOf: ['cma'] }], preferredCertificates: [] }],
    ['Military service completed and experience not required', { militaryRequired: true }],
    ['CMA certification is helpful but not required', { certificates: [], preferredCertificates: ['cma'] }],
    ['Minimum 3 years experience in an established company', { minYears: 3, maxYears: null }],
    ['شركة رائدة تأسست منذ 20 عاما', { minYears: null, maxYears: null }],
    ['Hybrid role: at least 3 days per week in the office.', { minYears: null, maxYears: null }],
    ['at least 3 hours', { minYears: null, maxYears: null }],
    ['3+', { minYears: null, maxYears: null }],
    ['CMA, CPA or ACCA preferred', { certificates: [], preferredCertificates: ['cma', 'cpa', 'acca'] }],
    ['CMA and / or CPA required', { certificates: [{ anyOf: ['cma', 'cpa'] }], preferredCertificates: [] }],
    ['يشترط CMA و/أو CPA', { certificates: [{ anyOf: ['cma', 'cpa'] }], preferredCertificates: [] }],
    ['CMA certification or a CPA certification required', { certificates: [{ anyOf: ['cma', 'cpa'] }] }],
    ['Egyptian nationality, English required', { nationalities: ['EG'], other: [] }],
    ['Egyptian or Sudanese nationality required', { nationalities: ['EG', 'SD'], other: [] }],
    ["Male candidates required for a women's clothing store", { gender: 'male' }],
    ['Minimum 3 years experience. Minimum 5 years experience required.', { minYears: 5, maxYears: null }],
    ['Minimum 5 years experience required. Minimum 3 years experience.', { minYears: 5, maxYears: null }],
    ['Age 25–35 and 3 years experience', { minYears: 3, maxYears: null }],
    // Round 1: connector runs, per-item scope, section defaults and independent statements.
    ['يشترط عضوية النقابة و رخصة قيادة', { certificates: [{ anyOf: ['driving_license'] }, { anyOf: ['eng_syndicate'] }] }],
    ['CMA أو CPA و PMP', { certificates: [{ anyOf: ['cma', 'cpa'] }, { anyOf: ['pmp'] }] }],
    ['CMA, CPA and ACCA', { certificates: [{ anyOf: ['acca'] }, { anyOf: ['cma'] }, { anyOf: ['cpa'] }] }],
    ['CMA certification or CPA certification required', { certificates: [{ anyOf: ['cma', 'cpa'] }] }],
    ['Certifications: CMA, CPA', { certificates: [{ anyOf: ['cma', 'cpa'] }] }],
    ['CMA not required', { certificates: [], preferredCertificates: [] }],
    ['لا يشترط CMA', { certificates: [], preferredCertificates: [] }],
    ['Accountant at CMA CGM Alexandria office', { certificates: [], preferredCertificates: [] }],
    ['Males only, Excel preferred', { gender: 'male' }],
    ["Males only.\nWe sell women's clothing.", { gender: 'male' }],
    ['We encourage women to apply, regardless of gender', { gender: null }],
    ['الشغل في مدرسه بنات بس المرتب كويس', { gender: null }],
    ['مطلوب بنات بس', { gender: 'female' }],
    ['Military service must be completed, experience not required', { militaryRequired: true }],
    ['Military service not required', { militaryRequired: false }],
    ['الخدمه العسكريه غير مطلوبه', { militaryRequired: false }],
    ['Nationality: Egyptian, age below 35', { nationalities: ['EG'], other: [] }],
    ['Sudanese nationality required', { nationalities: ['SD'], other: [] }],
    ['سوداني الجنسيه', { nationalities: ['SD'], other: [] }],
    ['خبرة في نفس المجال، 3 سنوات على الأقل', { minYears: 3, maxYears: null }],
    ['Experience, minimum 3 years', { minYears: 3, maxYears: null }],
    ['Age below 35 and at least 5 years experience', { minYears: 5, maxYears: null }],
    ['السن من 22 الي 30 سنه', { minYears: null, maxYears: null }],
    ["Minimum of 3 years' experience in accounting", { minYears: 3, maxYears: null }],
    ['3 years’ experience', { minYears: 3, maxYears: null }],
    ['3+ years in a similar role', { minYears: 3, maxYears: null }],
    ['3 سنوات علي الاقل في نفس المجال', { minYears: 3, maxYears: null }],
    ['Preferably 5 years experience.\nMinimum 3 years experience required.', { minYears: 3, maxYears: null }],
    ['Minimum 3 years experience. Not more than 6 years experience.', { minYears: 3, maxYears: 6 }],
    ['خبرة خمسة عشر عاما', { minYears: 15, maxYears: null }],
    ['Preferably living in Greater Cairo.\nResidents of Giza only.', { residency: { governorate: 'giza', metro: 'greater_cairo', text: 'giza only' } }],
    ['يشترط من سكان مدينة نصر فقط', { residency: null, other: [{ field: 'residency', text: 'من سكان مدينه نصر فقط' }] }],
    ['Residents of Greater Cairo', { residency: { governorate: null, metro: 'greater_cairo', text: 'greater cairo' } }],
    ['من سكان القاهره', { residency: { governorate: 'cairo', metro: 'greater_cairo', text: 'القاهره' } }],
    ['living in maadi', { residency: null, other: [{ field: 'residency', text: 'living in maadi' }] }],
    ['living in 6 october', { residency: null, other: [{ field: 'residency', text: 'living in 6 october' }] }],
    ['Preferred:\nCMA. male. Military service. living in Cairo. Egyptian nationality. 3 years experience.\nRequirements:\nCPA required.',
      { certificates: [{ anyOf: ['cpa'] }], preferredCertificates: ['cma'], gender: null, militaryRequired: false, residency: null, nationalities: null, minYears: null }],
    ['Excel preferred. CMA', { certificates: [{ anyOf: ['cma'] }] }],
    ['Preferred:\nCMA required. male required. Military service required. living in Cairo required. Egyptian nationality required. 3 years experience required.',
      { certificates: [{ anyOf: ['cma'] }], gender: 'male', militaryRequired: true, residency: { governorate: 'cairo', metro: 'greater_cairo', text: 'cairo required' }, nationalities: ['EG'], minYears: 3 }],
    ['Minimum 8 years experience. Maximum 3 years experience.', { minYears: null, maxYears: null, conflicts: ['experience'] }],
    ['Fresh graduates. Preferably 5 years experience.', { minYears: 0, maxYears: 1 }],
    ['ذكور فقط', { gender: 'male' }], ['مطلوب للذكور', { gender: 'male' }],
    ['النوع ذكر', { gender: 'male' }], ['الجنس ذكر', { gender: 'male' }],
    ['male required', { gender: 'male' }], ['gender male', { gender: 'male' }],
    ['female', { gender: 'female' }], ['للبنات والسيدات', { gender: 'female' }],
    ['النوع أنثى', { gender: 'female' }], ['مع ذكر الراتب المتوقع', { gender: null }],
    ['مطلوب محاسبة', { gender: null }], ['يفضل ذكور', { gender: null }],
    ['males preferred', { gender: null }], ['ذكور وإناث', { gender: null, conflicts: [] }],
    ['للجنسين', { gender: null }], ['من الجنسين', { gender: null }],
    ['male or female', { gender: null }], ['male/female', { gender: null }],
    ['males and females', { gender: null }], ['both genders', { gender: null }],
    ['any gender', { gender: null }], ['male. female', { gender: null, conflicts: [] }],
    ['مطلوب محاسب لشركه ملابس سيدات', { gender: null }],
    ['ladies fashion brand', { gender: null }], ['مدرسه بنات', { gender: null }],
    ['women empowerment program', { gender: null }],
    ['Requirements: - Male - 2-5 years experience', { gender: 'male', minYears: 2, maxYears: 5 }],
    ['- بنات', { gender: 'female' }], ['بنات فقط', { gender: 'female' }],
    ['Gender: Female', { gender: 'female' }], ['مطلوب انسات فقط', { gender: 'female' }],
    ['male candidates or female', { gender: null }], ['female applicants or males', { gender: null }],
    // «شباب» names young men: «شباب وبنات» is both sexes even with «بس» in the clause.
    ['مطلوب شباب وبنات بس لازم خبرة', { gender: null }], ['مطلوب شباب فقط', { gender: 'male' }],
    ['يشترط إنهاء الخدمة العسكرية', { militaryRequired: true }],
    ['military obligations', { militaryRequired: true }], ['موقف التجنيد', { militaryRequired: true }],
    ['لا يشترط التجنيد', { militaryRequired: false }], ['الخدمة العسكرية غير مطلوب', { militaryRequired: false }],
    ['مش شرط موقف التجنيد', { militaryRequired: false }], ['military service not required', { militaryRequired: false }],
    ['military status not a must', { militaryRequired: false }],
    ['إنهاء الخدمة', { militaryRequired: false }], ['نهاية الخدمة', { militaryRequired: false }],
    ['إعفاء ضريبي', { militaryRequired: false }],
    ['مصري الجنسية', { nationalities: ['EG'] }], ['الجنسية: مصرية', { nationalities: ['EG'] }],
    ['مصريين فقط', { nationalities: ['EG'] }], ['للمصريين فقط', { nationalities: ['EG'] }],
    ['للمصريين', { nationalities: ['EG'] }], ['Egyptian nationality', { nationalities: ['EG'] }],
    ['nationality: Saudi', { nationalities: ['SA'] }], ['Emirati nationals only', { nationalities: ['AE'] }],
    ['egyptians only', { nationalities: ['EG'] }], ['only egyptians', { nationalities: ['EG'] }],
    ['الجنسية مصري أو سعودي', { nationalities: ['EG', 'SA'] }],
    ['الجنسية مصري وسعودي', { nationalities: ['EG', 'SA'] }],
    ['الجنسية: المصرية', { nationalities: ['EG'] }],
    ['يفضل مصري الجنسية', { nationalities: null, other: [] }],
    ['Egyptian nationality preferred', { nationalities: null, other: [] }],
    ['مصري او سعودي الجنسية', { nationalities: ['EG', 'SA'] }],
    ['any nationality', { nationalities: null, other: [] }], ['all nationalities', { nationalities: null, other: [] }],
    ['جميع الجنسيات', { nationalities: null, other: [] }], ['أي جنسية', { nationalities: null, other: [] }],
    ['Nationality: Any', { nationalities: null, other: [] }],
    ['regardless of nationality', { nationalities: null, other: [] }],
    ['بغض النظر عن الجنسيه', { nationalities: null, other: [] }],
    ['الجنسيه: اي', { nationalities: null, other: [] }], ['الجنسيه والسن', { nationalities: null, other: [] }],
    ['الجنيه المصري', { nationalities: null, other: [] }], ['شركة مصرية', { nationalities: null, other: [] }],
    ['Egyptian market', { nationalities: null, other: [] }], ['Egyptian pounds', { nationalities: null, other: [] }],
    ['Egyptian Tax Authority', { nationalities: null, other: [] }],
    ['عربي الجنسية', { nationalities: null, other: [] }],
    ['Arab nationality', { nationalities: null, other: [] }],
    ['3-5 years experience', { minYears: 3, maxYears: 5 }],
    ['experience 3 to 5 years', { minYears: 3, maxYears: 5 }],
    ['خبرة من ٣ إلى ٥ سنوات', { minYears: 3, maxYears: 5 }],
    ['خبره 3 او 4 سنوات', { minYears: 3, maxYears: 4 }],
    ['3+ years of experience', { minYears: 3, maxYears: null }],
    ['at least 3 years experience', { minYears: 3, maxYears: null }],
    ['experience minimum of 4 years', { minYears: 4, maxYears: null }],
    ['experience min 2', { minYears: 2, maxYears: null }],
    ['خبره لا تقل عن 4 سنوات', { minYears: 4, maxYears: null }],
    ['خبره 4 سنوات علي الاقل', { minYears: 4, maxYears: null }],
    ['خبره علي الاقل 4 سنوات', { minYears: 4, maxYears: null }],
    ['خبره اكثر من 4 سنوات', { minYears: 4, maxYears: null }],
    ['خبرة 5 سنوات', { minYears: 5, maxYears: null }],
    ['up to 5 years experience', { minYears: null, maxYears: 5 }],
    ['experience maximum 5 years', { minYears: null, maxYears: 5 }],
    ['experience max 5', { minYears: null, maxYears: 5 }],
    ['not more than 5 years experience', { minYears: null, maxYears: 5 }],
    ['no more than 5 years experience', { minYears: null, maxYears: 5 }],
    ['خبرة لا تزيد عن 5 سنوات', { minYears: null, maxYears: 5 }],
    ['خبره حتي 5 سنوات', { minYears: null, maxYears: 5 }],
    ['خبرة بحد أقصى 5 سنوات', { minYears: null, maxYears: 5 }],
    ['خبرة سنة', { minYears: 1, maxYears: null }], ['خبرة سنة واحدة', { minYears: 1, maxYears: null }],
    ['خبرة سنتين', { minYears: 2, maxYears: null }], ['خبرة عامين', { minYears: 2, maxYears: null }],
    ['ثلاث سنوات خبره', { minYears: 3, maxYears: null }], ['خبره تلاته سنين', { minYears: 3, maxYears: null }],
    ['four years of experience', { minYears: 4, maxYears: null }],
    ['experience eight to ten years', { minYears: 8, maxYears: 10 }],
    ['خبره تمن سنوات', { minYears: 8, maxYears: null }],
    ['preferably 5 years experience', { minYears: null, maxYears: null }],
    ['5 years experience preferred', { minYears: null, maxYears: null }],
    ['fresh graduate with 3 years experience', { minYears: 3, maxYears: null }],
    ['fresh graduates', { minYears: 0, maxYears: 1 }], ['fresh grad', { minYears: 0, maxYears: 1 }],
    ['حديث التخرج', { minYears: 0, maxYears: 1 }], ['حديثي تخرج', { minYears: 0, maxYears: 1 }],
    ['بدون خبره', { minYears: 0, maxYears: 1 }],
    ['no experience required', { minYears: 0, maxYears: null }], ['لا يشترط خبره', { minYears: 0, maxYears: null }],
    ['السن من 22 إلى 30 سنة', { minYears: null, maxYears: null }],
    ['age 25-30 years experience', { minYears: null, maxYears: null }],
    ['خبره من 3 الي 5 سنوات، والسن لا يزيد عن 35', { minYears: 3, maxYears: 5 }],
    ['3-5 years experience, age below 35', { minYears: 3, maxYears: 5 }],
    ['Males 25-35 years', { minYears: null, maxYears: null, gender: 'male' }],
    ['- 2-5 years', { minYears: 2, maxYears: 5 }],
    ['age below 35, 3-5 years experience', { minYears: 3, maxYears: 5 }],
    ['experience 3 years, experience 8 years', { minYears: 8, maxYears: null }],
    ['experience 15-20 years', { minYears: 15, maxYears: 20 }],
    ['15-20 years', { minYears: null, maxYears: null }],
    ['aged 25 years', { minYears: null, maxYears: null }], ['25 years old', { minYears: null, maxYears: null }],
    ['شركة تعمل منذ 20 عاما', { minYears: null, maxYears: null }],
    ['inexperience 5 years', { minYears: null, maxYears: null }],
    ['refresh graduate', { minYears: null, maxYears: null }],
    ['experience 7-3 years', { minYears: null, maxYears: null, conflicts: ['experience'] }],
    ['experience 3 years. experience 8 years', { minYears: 8 }],
    ['fresh graduate. experience 8 years', { minYears: 8, maxYears: null }],
    ['من سكان مدينة نصر', { residency: null, other: [{ field: 'residency', text: 'من سكان مدينه نصر' }] }],
    ['residents of Alexandria', { residency: { governorate: 'alexandria', metro: 'alexandria', text: 'alexandria' } }],
    ['يفضل سكان القاهرة', { residency: null, other: [] }],
    ['preferably living in Cairo', { residency: null, other: [] }],
    ['Job location Cairo', { residency: null, other: [] }],
    ['المقيمين بالقاهرة', { residency: { governorate: 'cairo', metro: 'greater_cairo', text: 'القاهره' } }],
    ['يفضل للمقيمين بالجيزة', { residency: null, other: [] }],
    ['living in Atlantis', { residency: null, other: [{ field: 'residency', text: 'living in atlantis' }] }],
    ['living in Riyadh', { residency: null, other: [{ field: 'residency', text: 'living in riyadh' }] }],
    ['living in Cairo Riyadh', { residency: null, other: [{ field: 'residency', text: 'living in cairo riyadh' }] }],
    ['من سكان المنطقه القريبه من الشركه', { residency: null, other: [{ field: 'residency', text: 'من سكان المنطقه القريبه من الشركه' }] }],
    ['living in Cairo. living in Alexandria', { residency: null, conflicts: ['residency'] }],
    ['CMA, CPA or ACCA', { certificates: [{ anyOf: ['cma', 'cpa', 'acca'] }] }],
    ['CMA / CPA and/or ACCA', { certificates: [{ anyOf: ['cma', 'cpa', 'acca'] }] }],
    ['CMA & CPA', { certificates: [{ anyOf: ['cma'] }, { anyOf: ['cpa'] }] }],
    ['CMA وCPA', { certificates: [{ anyOf: ['cma'] }, { anyOf: ['cpa'] }] }],
    ['يشترط CMA او CPA', { certificates: [{ anyOf: ['cma', 'cpa'] }] }],
    ['CMA او CPA او ACCA', { certificates: [{ anyOf: ['cma', 'cpa', 'acca'] }] }],
    ['CMA و CPA', { certificates: [{ anyOf: ['cma'] }, { anyOf: ['cpa'] }] }],
    ['CMA or CPA', { certificates: [{ anyOf: ['cma', 'cpa'] }] }],
    ['CMA اول CPA', { certificates: [{ anyOf: ['cma'] }, { anyOf: ['cpa'] }] }],
    ['CMA او خبرة CPA', { certificates: [{ anyOf: ['cma'] }, { anyOf: ['cpa'] }] }],
    ['مسجل بنقابه المهندسين', { certificates: [{ anyOf: ['eng_syndicate'] }] }],
    ['منتسب لنقابه المهندسين', { certificates: [{ anyOf: ['eng_syndicate'] }] }],
    ['رخصة قيادة وسيارة خاصة', { certificates: [{ anyOf: ['driving_license'] }, { anyOf: ['own_car'] }] }],
    ['CMA with CPA', { certificates: [{ anyOf: ['cma'] }, { anyOf: ['cpa'] }] }],
    ['CMA CPA', { certificates: [{ anyOf: ['cma'] }, { anyOf: ['cpa'] }] }],
    ['CMA. CPA', { certificates: [{ anyOf: ['cma'] }, { anyOf: ['cpa'] }] }],
    ['يفضل CMA', { certificates: [], preferredCertificates: ['cma'] }],
    ['CPA is a plus', { certificates: [], preferredCertificates: ['cpa'] }],
    ['CMA or CPA preferred', { certificates: [], preferredCertificates: ['cma', 'cpa'] }],
    ['preferred CMA, CPA required', { certificates: [{ anyOf: ['cpa'] }], preferredCertificates: ['cma'] }],
    ['required CMA, CPA preferred', { certificates: [{ anyOf: ['cma'] }], preferredCertificates: ['cpa'] }],
    ['preferred CMA required', { certificates: [{ anyOf: ['cma'] }], preferredCertificates: [] }],
    ['required CMA preferred', { certificates: [], preferredCertificates: ['cma'] }],
    ['preferred qualifications must include CMA', { certificates: [{ anyOf: ['cma'] }] }],
    ['required qualifications preferably include CMA', { certificates: [], preferredCertificates: ['cma'] }],
    ['preferred one two three four five six CMA', { certificates: [{ anyOf: ['cma'] }] }],
    ['CMA one two three four preferred', { certificates: [{ anyOf: ['cma'] }] }],
    ['preferred. CMA', { certificates: [], preferredCertificates: ['cma'] }],
    ['preferred\nCMA', { certificates: [], preferredCertificates: ['cma'] }],
    ['preferred - CMA', { certificates: [], preferredCertificates: ['cma'] }],
    ['ACCA Careers', { certificates: [], preferredCertificates: [] }],
    ['ACCA global', { certificates: [] }], ['ACCA jobs', { certificates: [] }],
    ['Big 4 or CPA firm experience', { certificates: [] }],
    ['ACCA Approved Employer', { certificates: [] }],
    ['CPA is a must', { certificates: [{ anyOf: ['cpa'] }] }],
  ];
  for (const negation of ['not required', 'not a must', 'not mandatory', 'not necessary', 'optional',
    'لا يشترط', 'غير مطلوب', 'مش شرط', 'مش مطلوب', 'غير ضروري', 'مش ضروري', 'غير اساسي']) {
    for (const phrase of [`CMA ${negation}`, `${negation} CMA`]) {
      cases.push([phrase, { certificates: [], preferredCertificates: [] }]);
      assert.deepEqual(extractCertificateMentions(phrase), [], phrase);
    }
    cases.push([`male candidates ${negation}`, { gender: null }],
      [`military service ${negation}`, { militaryRequired: false }],
      [`living in Cairo ${negation}`, { residency: null, other: [] }],
      [`Egyptian nationality ${negation}`, { nationalities: null, other: [] }]);
  }
  for (const phrase of ['irrespective of gender', 'all genders', 'بغض النظر عن النوع', 'بغض النظر عن الجنس', 'ذكور واناث', 'شباب وبنات']) {
    cases.push([`Males only. ${phrase}`, { gender: null }]);
  }
  for (const heading of ['preferred', 'preferably', 'nice to have', 'good to have', 'bonus', 'pluses', 'plus', 'desired', 'desirable',
    'advantage', 'advantages', 'يفضل', 'ويفضل', 'يستحسن', 'ميزه', 'مميزات اضافيه']) {
    cases.push([`${heading}\nCMA`, { certificates: [], preferredCertificates: ['cma'] }]);
  }
  for (const heading of ['requirements', 'qualifications', 'skills', 'responsibilities', 'duties', 'benefits', 'what we offer',
    'about us', 'additional information', 'how to apply', 'المتطلبات', 'الشروط', 'المؤهلات', 'المهام', 'المسؤوليات',
    'المسيوليات', 'المميزات', 'نقدم', 'المطلوب', 'طريقه التقديم']) {
    cases.push([`Preferred:\nCPA\n${heading}\nCMA`, { certificates: [{ anyOf: ['cma'] }], preferredCertificates: ['cpa'] }]);
  }
  for (const [n, phrases] of [
    [11, ['احدي عشر', 'احد عشر', 'eleven']], [12, ['اثني عشر', 'اثنا عشر', 'اتناشر', 'twelve']],
    [13, ['ثلاثه عشر', 'تلاتاشر', 'thirteen']], [14, ['اربعه عشر', 'اربعتاشر', 'fourteen']],
    [15, ['خمسه عشر', 'خمستاشر', 'fifteen']], [16, ['سته عشر', 'ستاشر', 'sixteen']],
    [17, ['سبعه عشر', 'سبعتاشر', 'seventeen']], [18, ['ثمانيه عشر', 'تمنتاشر', 'eighteen']],
    [19, ['تسعه عشر', 'تسعتاشر', 'nineteen']], [20, ['عشرين', 'عشرون', 'twenty']],
  ] as const) for (const phrase of phrases) cases.push([`experience ${phrase} years`, { minYears: n, maxYears: null }]);
  for (const phrase of ['established', 'founded', 'since', 'history', 'serving', 'in business', 'in the market', 'تاسست', 'منذ', 'تاريخ', 'في السوق', 'عريقه']) {
    cases.push([`${phrase} 3 years experience`, { minYears: 3, maxYears: null }],
      [`${phrase} 20 years, minimum 3 years experience`, { minYears: 3, maxYears: null }]);
  }
  for (const phrase of ['at least 3 years', 'minimum of 3 years', 'min 3 years', 'لا تقل عن 3 سنوات',
    'علي الاقل 3 سنوات', '3 سنوات علي الاقل', '3 سنوات فاكثر', '3 سنوات او اكثر', '3 years or more', '3 سنوات فما فوق']) {
    cases.push([phrase, { minYears: 3, maxYears: null }]);
  }
  cases.push(
    ['15+ years in a similar role', { minYears: null, maxYears: null }],
    ['3 years old experience', { minYears: null, maxYears: null }],
    ['3 yrs old experience', { minYears: null, maxYears: null }],
    ['3 سنوات من العمر خبره', { minYears: null, maxYears: null }],
    ['CMA, Excel not required', { certificates: [{ anyOf: ['cma'] }] }],
    ['Males only preferred', { gender: 'male' }],
    ['ذكور فقط يفضل', { gender: 'male' }],
    ['male candidates, female clothing', { gender: 'male' }],
    ['military service one two three four not required', { militaryRequired: true }],
    ['living in Cairo preferred, residents of Giza required', { residency: { governorate: 'giza', metro: 'greater_cairo', text: 'giza required' } }],
    ['Nationality: Egyptian, Saudi preferred', { nationalities: ['EG'] }],
    ['Egyptian nationality preferred, Egyptian nationality required', { nationalities: ['EG'] }],
    ['Preferred:\nذكور فقط:', { gender: 'male' }],
    ['3+ years:', { minYears: 3, maxYears: null }],
    ['Fresh graduates:', { minYears: 0, maxYears: 1 }],
    ['Sudanese nationality:', { nationalities: ['SD'], other: [] }],
    ['living in Cairo maadi', { residency: null, other: [{ field: 'residency', text: 'living in cairo maadi' }] }],
    ['living in القاهره الكبري', { residency: { governorate: null, metro: 'greater_cairo', text: 'القاهره الكبري' } }],
    ['living in Cairo. living in Alexandria. living in Cairo', { residency: null, conflicts: ['residency'] }],
    ['Preferred:\nExcel preferred:\nCMA', { certificates: [], preferredCertificates: ['cma'] }],
  );
  for (const connector of ['and/or', 'and / or', 'و/او', 'و / او', 'و او']) {
    cases.push([`CMA ${connector} CPA required`, { certificates: [{ anyOf: ['cma', 'cpa'] }] }]);
  }
  for (const descriptor of ['a', 'an', 'the', 'certifications', 'certificates', 'certified', 'holder', 'holders', 'شهاده', 'حاصل علي']) {
    cases.push([`CMA or ${descriptor} CPA required`, { certificates: [{ anyOf: ['cma', 'cpa'] }] }]);
  }
  for (const cue of ['helpful', 'beneficial', 'an asset', 'a bonus', 'bonus', 'welcome', 'welcomed', 'would be good', 'is good', 'ميزه اضافيه', 'يعتبر ميزه', 'افضليه']) {
    cases.push([`CMA ${cue}`, { certificates: [], preferredCertificates: ['cma'] }]);
  }
  for (const heading of ['Required experience:', 'Required skills:', 'Must have:', 'الشروط المطلوبه:', 'requirements:', 'requirement:', 'mandatory:', 'essential:', 'basic:', 'minimum:', 'يشترط:', 'المتطلبات:', 'الاساسيه:']) {
    cases.push([`Preferred qualifications:\nCMA\n${heading}\nAt least 5 years in accounting.`, { minYears: 5, preferredCertificates: ['cma'] }]);
  }
  for (const heading of ['Preferred experience:', 'Preferred skills:']) {
    cases.push([`${heading}\n3 years experience. CMA`, { minYears: null, certificates: [], preferredCertificates: ['cma'] }]);
  }
  for (const language of ['english', 'arabic', 'french', 'german', 'italian', 'spanish', 'chinese', 'russian', 'turkish',
    'انجليزي', 'انجليزيه', 'عربي', 'عربيه', 'فرنساوي', 'فرنسي', 'فرنسيه', 'الماني', 'المانيه', 'ايطالي', 'اسباني', 'تركي', 'روسي', 'صيني', 'لغه', 'اللغه']) {
    cases.push([`Egyptian nationality, ${language} required`, { nationalities: ['EG'], other: [] }],
      [`${language} nationality required`, { nationalities: null, other: [] }]);
  }
  for (const connector of ['and', 'or', 'but', 'و', 'او', 'لكن', 'بس']) {
    cases.push([`CMA required ${connector} CPA optional`, { certificates: [{ anyOf: ['cma'] }], preferredCertificates: [] }]);
  }
  for (const separator of ['and', 'و', ',', '،', 'experience']) {
    cases.push([`Age 35 ${separator} 3 years experience`, { minYears: 3, maxYears: null }]);
  }
  for (const statements of [
    ['Minimum 3 years experience', 'Minimum 5 years experience required'],
    ['Maximum 7 years experience', 'Maximum 5 years experience required'],
    ['Minimum 8 years experience', 'Maximum 5 years experience'],
  ]) {
    const forward = extractJobRequirements('', statements.join('. '));
    const backward = extractJobRequirements('', [...statements].reverse().join('. '));
    assert.deepEqual(forward, backward, statements.join('. '));
    JobRequirementsSchema.parse(forward);
  }
  cases.push(
    ['Maximum 7 years experience. Maximum 5 years experience required.', { minYears: null, maxYears: 5 }],
    ['CMA required CPA optional', { certificates: [{ anyOf: ['cma'] }] }],
    ['optional CPA and CMA required', { certificates: [{ anyOf: ['cma'] }] }],
    ['CMA helpful but not required', { certificates: [], preferredCertificates: ['cma'] }],
    ['CMA required and military service optional', { certificates: [{ anyOf: ['cma'] }], militaryRequired: false }],
    ['male candidates required and military service optional', { gender: 'male', militaryRequired: false }],
    ['Military service required experience optional', { militaryRequired: true }],
    ['Egyptian nationality, Saudi required', { nationalities: ['EG'], other: [] }],
    ['Nationality: Egyptian or Sudanese required', { nationalities: ['EG', 'SD'], other: [] }],
    ['3+ days in the office', { minYears: null, maxYears: null }],
    ['established 3+ years in the market', { minYears: null, maxYears: null }],
    ['male candidates or a female', { gender: null }],
    ['male candidates required or female', { gender: null }],
    ['Required preferred experience:\n3 years experience', { minYears: 3 }],
  );
  for (const connector of ['or', 'او', 'أو', '/']) {
    cases.push([`2 years experience ${connector} 3 years experience`, { minYears: 2, maxYears: null }],
      [`3 years experience ${connector} 2 years experience`, { minYears: 2, maxYears: null }]);
  }
  for (const cue of ['not required', 'not a must', 'optional', 'غير مطلوب', 'مش شرط']) {
    const text = `CMA or CPA ${cue}`;
    cases.push([text, { certificates: [], preferredCertificates: [] }]);
    assert.deepEqual(extractCertificateMentions(text), [], text);
  }
  for (const company of ['company', 'firm', 'group', 'established', 'founded', 'since', 'history', 'serving', 'market', 'we', 'our',
    'شركه', 'شركتنا', 'مجموعه', 'تاسست', 'منذ', 'تاريخ', 'عريقه', 'السوق', 'لديها', 'لها']) {
    cases.push([`${company} experience 20 years, experience 3 years required`, { minYears: 3, maxYears: null }],
      [`experience 14 years in ${company}`, { minYears: 14, maxYears: null }]);
  }
  for (const [text, want] of cases) {
    const result = extractJobRequirements('', text);
    JobRequirementsSchema.parse(result);
    assert.equal(result.source, 'code');
    assert.equal(result.version, REQUIREMENTS_EXTRACT_VERSION);
    for (const [field, value] of Object.entries(want)) assert.deepEqual(result[field as keyof JobRequirements], value, `${text}: ${field}`);
  }
  console.log(`✓ requirements: ${cases.length} Arabic/English field, cue, boundary and negative cases pass schema`);

  const governorates = [
    ['cairo', 'القاهرة', 'Cairo'], ['giza', 'الجيزة', 'Giza'], ['qalyubia', 'القليوبية', 'Qalyubia'],
    ['alexandria', 'الإسكندرية', 'Alexandria'], ['sharqia', 'الشرقية', 'Sharqia'], ['suez', 'السويس', 'Suez'],
    ['ismailia', 'الإسماعيلية', 'Ismailia'], ['port_said', 'بورسعيد', 'Port Said'],
    ['dakahlia', 'الدقهلية', 'Dakahlia'], ['gharbia', 'الغربية', 'Gharbia'], ['monufia', 'المنوفية', 'Monufia'],
    ['beheira', 'البحيرة', 'Beheira'], ['red_sea', 'البحر الأحمر', 'Red Sea'], ['south_sinai', 'جنوب سينا', 'South Sinai'],
    ['damietta', 'دمياط', 'Damietta'], ['kafr_el_sheikh', 'كفر الشيخ', 'Kafr El Sheikh'],
    ['fayoum', 'الفيوم', 'Fayoum'], ['beni_suef', 'بني سويف', 'Beni Suef'], ['minya', 'المنيا', 'Minya'],
    ['assiut', 'أسيوط', 'Assiut'], ['sohag', 'سوهاج', 'Sohag'], ['qena', 'قنا', 'Qena'],
    ['luxor', 'الأقصر', 'Luxor'], ['aswan', 'أسوان', 'Aswan'], ['matrouh', 'مطروح', 'Matrouh'],
    ['new_valley', 'الوادي الجديد', 'New Valley'], ['north_sinai', 'شمال سينا', 'North Sinai'],
  ] as const;
  assert.equal(governorates.length, 27);
  assert.deepEqual(governorates.map(([id]) => id).sort(), [...GOVERNORATE_IDS].sort());
  const resident: SanadMatchProfile = {
    id: 'resident', track: 'accounting', roleIds: ['acc_general'], years: null,
    city: { governorate: null, metro: null }, restrictToGovernorate: false,
    gender: null, militaryStatus: null, nationality: null, certificates: [], certificatesComplete: false,
    skills: [], currentEmployer: null, excludedEmployers: [], answers: {},
  };
  const residencyContext = { nowMs: Date.parse('2026-11-23T10:00:00+02:00'), policy: DEFAULT_MATCH_POLICY };
  for (const [governorate, arabic, english] of governorates) {
    const aliases = [...new Set([arabic, english, ...[...GOVERNORATE_ALIASES].filter((alias) => resolvePlace(alias).governorate === governorate)])];
    for (const alias of aliases) {
      const text = /[a-z]/i.test(alias) ? `Residents of ${alias}` : `من سكان ${alias}`;
      const result = extractJobRequirements('', text);
      JobRequirementsSchema.parse(result);
      assert.deepEqual(result.residency, {
        governorate, metro: resolvePlace(alias).metro, text: normalizeText(alias),
      }, text);
      assert.deepEqual(result.other, [], text);
      const residencyJob = matchJobFromVacancy('residency', { requirements: result });
      for (const [actual, status, code] of [
        [governorate, 'pass', 'residency_ok'],
        [governorate === 'cairo' ? 'sohag' : 'cairo', 'fail', 'residency_mismatch'],
      ] as const) {
        const checked = evaluateRequirements({ ...resident, city: { governorate: actual, metro: null } }, residencyJob, residencyContext)
          .checks.find((c) => c.id === 'residency');
        assert.equal(checked?.status, status, `${text}: ${actual}`);
        assert.equal(checked?.code, code, `${text}: ${actual}`);
      }
    }
  }
  console.log('✓ residency: all 27 governorates, Arabic/English aliases and matching/mismatching profiles');

  for (const district of ['مدينة نصر', 'القاهرة الجديدة', 'بني سويف الجديدة', 'مرسى مطروح', 'جرجا', 'دسوق',
    'العبور', 'شبرا الخيمة', 'بنها', 'Nasr City', 'New Cairo', 'Marsa Matrouh', 'Benha']) {
    const text = /[a-z]/i.test(district) ? `Residents of ${district}` : `من سكان ${district}`;
    const result = extractJobRequirements('', text);
    assert.equal(result.residency, null, text);
    assert.deepEqual(result.other, [{ field: 'residency', text: normalizeText(text) }], text);
  }
  console.log('✓ residency: district/town restrictions remain customer questions');

  for (const [gender, phrases] of [
    ['male', ['ذكور', 'للذكور', 'الذكور', 'النوع ذكر', 'الجنس ذكر', 'ذكر فقط', 'رجال فقط',
      'males only', 'male only', 'men only', 'gender male', 'male candidates', 'male applicants']],
    ['female', ['اناث', 'للاناث', 'الاناث', 'النوع انثي', 'الجنس انثي', 'انثي فقط',
      'females only', 'female only', 'women only', 'ladies only', 'gender female', 'female candidates', 'female applicants']],
  ] as const) for (const phrase of phrases) {
    assert.equal(extractJobRequirements('', `${phrase} for an accounting role`).gender, gender, phrase);
  }
  for (const certificate of ['CMA', 'CPA', 'ACCA', 'CIA']) for (const suffix of ['firm', 'firms', 'approved', 'employer', 'careers', 'global', 'jobs', 'cgm']) {
    const text = `${certificate} ${suffix}`;
    assert.deepEqual(extractJobRequirements('', text).certificates, [], text);
    assert.deepEqual(extractCertificateMentions(text), [], text);
  }

  const skills: [string, string[]][] = [
    ['SAP 2000 SAP FICO', ['sap', 'sap2000']], ['SAP 2000', ['sap2000']], ['sapphire', []],
    ['ضريبة القيمة المضافة', ['vat']], ['value added tax', ['vat']], ['دفتر الأستاذ', []],
    ['الرواتب مجزية والمرتبات ممتازة', []], ['حساب المرتبات', ['payroll']],
    ['safe working environment', []], ['ETABS and SAFE', ['etabs', 'csi_safe']],
    ['SAP2000 SAFE', ['sap2000', 'csi_safe']], ['STAAD PRO and safe', ['csi_safe', 'staad']],
    ['ETABS. safe working environment', ['etabs']], ['CSI SAFE', ['csi_safe']], ['safe csi', ['csi_safe']],
    ['Odoo اودو OpenERP', ['odoo']], ['AutoCAD REVIT autocad', ['autocad', 'revit']],
    ['اكسيل power-bi الفاتورة الإلكترونية', ['excel', 'power_bi', 'e_invoicing']],
    ['a chance to excel in your career', []], ['we excel at accounting', []], ['a chance to excel', []],
    ['Proficiency in Excel', ['excel']], ['MS Excel', ['excel']], ['اكسل', ['excel']],
    ['Oracle Fusion, D365, Quick Books', ['oracle', 'ms_dynamics', 'quickbooks']],
    ['IFRS Egyptian accounting standards Taxation', ['ifrs', 'eas', 'tax']],
    ['stock control Civil 3D P6 MS Project Sketch Up', ['inventory', 'civil3d', 'primavera', 'ms_project', 'sketchup']],
    ['Acme PLC', []], ['Acme PLC is hiring accountants', []], ['Acme PLC, Cairo', []],
    ['Acme PLC is hiring an automation engineer', []],
    ['PLC programming', ['plc']], ['Experience with PLC', ['plc']], ['Siemens PLC', ['plc']],
    ['SCADA', ['plc']], ['Skills: PLC, SCADA', ['plc']], ['PLC, AutoCAD', ['autocad', 'plc']],
    ['Huawei P6 mobile phone', []], ['Office P6', []], ['P6', []], ['Grade P6, Excel required', ['excel']],
    ['Primavera P6', ['primavera']], ['P6 scheduling', ['primavera']], ['Planning using P6', ['primavera']],
    ['جدولة باستخدام P6', ['primavera']], ['Skills: P6', ['primavera']], ['AutoCAD, P6', ['autocad', 'primavera']],
    ['Tekla 3d studio max Lumion Navisworks BIM', ['tekla', '3ds_max', 'lumion', 'navisworks', 'bim']],
    ['HAP software DIALux EVO solid works air conditioning fire alarm SCADA', ['carrier_hap', 'dialux', 'solidworks', 'hvac', 'fire_fighting', 'plc']],
  ];
  for (const [text, want] of skills) assert.deepEqual(extractSkills(text), want, text);
  assert.deepEqual(extractSkills(skills.map(([s]) => s).join('\n')), [...SANAD_TEXT_SKILL_IDS]);
  assert.deepEqual(extractCertificateMentions('CMA CPA ACCA CIA CFA Dip IFR PMP LEED AP نقابة المهندسين رخصة قيادة يمتلك سيارة'), [...SANAD_CERTIFICATE_IDS]);
  assert.deepEqual(extractCertificateMentions('ACCA Careers, ACCA global, ACCA jobs'), []);
  assert.deepEqual(extractCertificateMentions('preferred CPA and CMA. CPA'), ['cma', 'cpa']);
  const oversized = extractJobRequirements('', 'CMA, CPA, ACCA, CIA, CFA, DipIFR or PMP');
  JobRequirementsSchema.parse(oversized);
  assert.deepEqual(oversized.certificates, []);
  assert.equal(oversized.other[0]?.field, 'certificate', 'oversized OR lists stay one reviewable requirement');
  JobRequirementsSchema.parse(extractJobRequirements('', SANAD_CERTIFICATE_IDS.join('. ')));
  console.log('✓ skills/certificates: canonical order, deduplication, longest alias consumption and exclusions');
  gluedArabicProcliticsMatchLatinSkills();

  for (const [name, code] of [['مصريه', 'EG'], ['Saudi', 'SA'], ['emirati', 'AE'], ['كويتيين', 'KW'], ['قطريه', 'QA'], ['bahraini', 'BH'], ['عماني', 'OM'], ['jordanian', 'JO']]) {
    assert.deepEqual(mapNationality(`nationality: ${name}`), { codes: [code] });
  }
  assert.deepEqual(mapNationality('عربي الجنسية'), { other: 'عربي الجنسيه' });
  assert.equal(mapNationality('any nationality'), null);
  for (const text of ['الجنيه المصري', 'شركة مصرية', 'Egyptian market', 'Egyptian pounds', 'Egyptian Tax Authority']) assert.equal(mapNationality(text), null, text);
  console.log('✓ nationality helper: eight country mappings, unknown wording and unrestricted nationality');

  const base = extractJobRequirements('', '');
  const a: JobRequirements = { ...base, gender: 'male', nationalities: ['EG', 'SA'], minYears: 3,
    certificates: [{ anyOf: ['cpa', 'cma'] }], preferredCertificates: ['pmp'],
    residency: { governorate: 'cairo', metro: 'greater_cairo', text: 'z cairo' },
    other: [{ field: 'other', text: 'أخرى' }], conflicts: ['military'] };
  const b: JobRequirements = { ...base, source: 'llm', version: 'future', gender: 'female', nationalities: ['SA'], maxYears: 2,
    certificates: [{ anyOf: ['cma', 'cpa'] }], preferredCertificates: ['cma'],
    residency: { governorate: 'alexandria', metro: 'alexandria', text: 'alexandria' },
    other: [{ field: 'other', text: 'اخري' }], militaryRequired: true, conflicts: ['certificates'] };
  const d: JobRequirements = { ...base, nationalities: ['EG'], other: [{ field: 'certificate', text: 'local diploma' }] };
  const want = unionRequirements([a, b, d]);
  for (const permutation of [[a, b, d], [a, d, b], [b, a, d], [b, d, a], [d, a, b], [d, b, a]]) {
    const actual = unionRequirements(permutation);
    assert.deepEqual(actual, want);
    JobRequirementsSchema.parse(actual);
  }
  assert.deepEqual(want?.conflicts, ['gender', 'military', 'nationality', 'experience', 'certificates', 'residency']);
  assert.deepEqual([want?.gender, want?.nationalities, want?.minYears, want?.maxYears, want?.residency], [null, null, null, null, null]);
  assert.equal(want?.source, 'merged'); assert.equal(want?.version, 'mixed');
  assert.equal(want?.militaryRequired, true);
  assert.deepEqual(want?.certificates, [{ anyOf: ['cma', 'cpa'] }]);
  assert.equal(want?.other.length, 2, 'normalised other text dedupes');
  assert.equal(unionRequirements([]), null);
  const sameResidence = { ...a, residency: { ...a.residency!, text: 'a cairo' } };
  assert.equal(unionRequirements([a, sameResidence])?.residency?.text, 'a cairo');
  assert.equal(unionRequirements([sameResidence, a])?.residency?.text, 'a cairo');
  assert.deepEqual(unionRequirements([a, { ...base, nationalities: ['SA'] }])?.nationalities, ['SA']);
  assert.deepEqual(unionRequirements([a, { ...base, minYears: 4, maxYears: 6 }])?.minYears, 4);
  assert.equal(unionRequirements([a])?.source, 'code');
  assert.equal(unionRequirements([a])?.version, REQUIREMENTS_EXTRACT_VERSION);
  assert.equal(unionRequirements([{ ...base, other: Array.from({ length: 12 }, (_, i) => ({ field: 'other' as const, text: `item ${i}` })) }])?.other.length, 10);
  console.log('✓ union: all six permutations, every conflict, intersections, bounds, deterministic text and caps');

  const merged = mergeParsedRequirements(extractJobRequirements('', 'ذكور فقط. خبرة 3 سنوات'), {
    gender: 'female', militaryServiceRequired: true, nationality: 'Egyptian', minYears: 4, maxYears: 7,
    certificates: ['CMA or CPA', 'local diploma'], residency: 'Cairo',
  });
  JobRequirementsSchema.parse(merged);
  assert.equal(merged.source, 'merged'); assert.equal(merged.gender, null);
  assert.equal(merged.militaryRequired, true); assert.deepEqual(merged.nationalities, ['EG']);
  assert.deepEqual([merged.minYears, merged.maxYears], [4, 7]);
  assert.deepEqual(merged.certificates, [{ anyOf: ['cma', 'cpa'] }]);
  assert.deepEqual(merged.other, [{ field: 'certificate', text: 'local diploma' }]);
  assert.equal(merged.residency?.governorate, 'cairo');
  const unmapped = mergeParsedRequirements(base, { gender: null, militaryServiceRequired: false, nationality: 'Arab nationality', minYears: 50, maxYears: 60, certificates: [], residency: 'Atlantis' });
  JobRequirementsSchema.parse(unmapped);
  assert.deepEqual([unmapped.minYears, unmapped.maxYears], [40, 50]);
  assert.deepEqual(unmapped.other, [{ field: 'nationality', text: 'arab nationality' }, { field: 'residency', text: 'Atlantis' }]);
  const reversed = mergeParsedRequirements(base, { gender: null, militaryServiceRequired: false, nationality: null, minYears: 8, maxYears: 2, certificates: [], residency: null });
  assert.deepEqual([reversed.minYears, reversed.maxYears, reversed.conflicts], [null, null, ['experience']]);
  console.log('✓ parser merge: canonical facts, unknown requirements, clamping and contradictions');

  const member: VacancyMember = { disposition: 'email_auto', channel: 'email', earliestMs: null, lastSeenMs: 1, ambiguous: false, requirements: a, skills: ['autocad'], employerNameKey: 'acme' };
  const aggregate = aggregateMembers({ live: member, dropped: { ...member, disposition: 'drop', requirements: b, skills: ['revit'], employerNameKey: 'beta' } });
  assert.equal(aggregate.requirements?.gender, 'male'); assert.deepEqual(aggregate.skills, ['autocad']);
  assert.deepEqual(aggregate.employerNameKeys, ['acme', 'beta']); assert.equal(aggregate.confidential, false);
  const { requirements: _r, skills: _s, employerNameKey: _e, ...legacy } = member;
  const old = aggregateMembers({ old: legacy as VacancyMember });
  assert.deepEqual([old.requirements, old.skills, old.employerNameKeys, old.confidential], [null, [], [], true]);
  assert.deepEqual([aggregateMembers({}).requirements, aggregateMembers({}).skills], [null, []]);
  console.log('✓ aggregation: eligible facts, all employer names and legacy-member defaults');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
