import './sanad-test-guard';
// Phase B · B4 normalisation: Arabic relative dates, working-day freshness, places, roles, seniority.
import assert from 'node:assert/strict';
import { normalizePosting } from '../sanad/jobs/normalize';
import {
  judgeFreshness, parseRelativeAge, publicationInterval, vacancyEarliestMs, workingHoursBetween,
} from '../sanad/jobs/dates';
import { placeMatches, reconcileWorkplace, resolvePlace } from '../sanad/jobs/places';
import { buildJSearchParams, classifyRole, displayJobTitle, extractSeniority, JSEARCH_SEED_ROLE_IDS, PHASE_B_SEED, SANAD_ROLE_IDS, SANAD_ROLES, titleSeniority } from '../sanad/jobs/roles';

const cairo = (iso: string) => Date.parse(`${iso}+02:00`); // Cairo is UTC+2 in late November (no DST)
const H = 3_600_000;
const NONE = new Set<string>();

async function main() {
  // Stage 2 #6: IT architects are outside the building discipline.
  for (const title of ['Software Architect', 'Cloud Solutions Architect', 'Data Architect',
    'Network Architect', 'Automation Architect - Cloud']) assert.notEqual(classifyRole(title), 'eng_architect', title);
  assert.equal(classifyRole('Automation Architect - Cloud'), null, 'IT architect is not an engineering signal');
  for (const title of ['Architect', 'Senior Architect - Revit', 'Landscape Architect', 'مهندس معماري',
    'Cloud Architect - Building Design Studio']) assert.equal(classifyRole(title), 'eng_architect', title);
  const posting = normalizePosting({
    source: 'telegram', sourceJobId: 'requirements-intake', observedAtMs: 0, title: 'Civil Engineer AutoCAD',
    description: 'ذكور فقط. 3-5 years experience. Revit', employerName: null, employerWebsite: null,
    publisher: null, locationText: 'Cairo', ageLabel: null, postedAtMs: null, applyOptions: [], applyLink: null,
  });
  assert.deepEqual([posting.requirements.gender, posting.requirements.minYears, posting.requirements.maxYears], ['male', 3, 5]);
  assert.deepEqual(posting.skills, ['autocad', 'revit']);
  console.log('✓ normalisation: requirements and skills extracted from title and description');
  // ── Relative ages, exactly as the Egypt feed writes them ──
  assert.deepEqual(parseRelativeAge('قبل يومين'), { n: 2, unit: 'day', openEnded: false });
  assert.deepEqual(parseRelativeAge('قبل ٤ أيام'), { n: 4, unit: 'day', openEnded: false });
  assert.deepEqual(parseRelativeAge('قبل يوم واحد'), { n: 1, unit: 'day', openEnded: false });
  assert.deepEqual(parseRelativeAge('قبل ١٠ ساعات'), { n: 10, unit: 'hour', openEnded: false });
  assert.deepEqual(parseRelativeAge('قبل ٢٤ ساعة'), { n: 24, unit: 'hour', openEnded: false });
  assert.deepEqual(parseRelativeAge('قبل ٢٨ دقيقة'), { n: 28, unit: 'minute', openEnded: false });
  assert.deepEqual(parseRelativeAge('قبل أسبوعين'), { n: 2, unit: 'week', openEnded: false });
  assert.deepEqual(parseRelativeAge('قبل شهر'), { n: 1, unit: 'month', openEnded: false });
  assert.deepEqual(parseRelativeAge('2 days ago'), { n: 2, unit: 'day', openEnded: false });
  assert.equal(parseRelativeAge('30+ days ago')?.openEnded, true);
  assert.deepEqual(parseRelativeAge('منذ 3 أيام'), { n: 3, unit: 'day', openEnded: false });
  assert.deepEqual(parseRelativeAge('an hour ago'), { n: 1, unit: 'hour', openEnded: false });
  // "Today" = within the last day (review G12).
  for (const t of ['اليوم', 'Today', 'Just posted']) assert.deepEqual(parseRelativeAge(t), { n: 0, unit: 'day', openEnded: false }, t);
  // Compound or vague ages are refused, never shortened (review P5).
  for (const bad of ['', null, 'منذ', 'قريبا', 'posted recently', '3 days 2 hours ago', 'قبل 3 أيام و ساعتين', 'قبل كام يوم', 'few days ago', 'قبل يومين تقريبا']) {
    assert.equal(parseRelativeAge(bad as string), null, String(bad));
  }
  console.log('✓ relative Arabic/English ages parsed; compound/vague labels → null');

  // ── Interval: rounded-down label → judged on its OLDEST end ──
  const sunday10 = cairo('2026-11-22T10:00:00');
  const iv = publicationInterval(parseRelativeAge('قبل يومين')!, sunday10)!;
  assert.equal(iv.earliestMs, sunday10 - 72 * H);
  assert.equal(iv.latestMs, sunday10 - 48 * H);
  assert.equal(publicationInterval(parseRelativeAge('30+ days ago')!, sunday10), null, 'open-ended has no defensible bound');

  // ── Working hours: Fri/Sat and holidays don't age a post (DECISIONS #21) ──
  // Thu 10:00 → Sun 10:00 = 14 h (Thu) + 0 (Fri) + 0 (Sat) + 10 h (Sun).
  assert.equal(workingHoursBetween(cairo('2026-11-19T10:00:00'), sunday10, NONE), 24);
  assert.equal(workingHoursBetween(cairo('2026-11-20T09:00:00'), cairo('2026-11-21T20:00:00'), NONE), 0, 'a whole weekend counts zero');
  assert.equal(workingHoursBetween(cairo('2026-11-22T00:00:00'), cairo('2026-11-24T00:00:00'), new Set(['2026-11-23'])), 24, 'a holiday counts zero');
  const jan6 = cairo('2026-01-06T00:00:00'), jan8 = cairo('2026-01-08T00:00:00');
  assert.equal(judgeFreshness(jan6, jan8).workingHours, 24, 'omitted holidays retain the built-in January 7 holiday');
  assert.equal(judgeFreshness(jan6, jan8, NONE).workingHours, 48, 'an explicit empty set replaces the built-in holidays');
  const thu = judgeFreshness(iv.earliestMs, sunday10, NONE);
  assert.equal(thu.fresh, true, '«قبل يومين» on Sunday = posted Thursday → 24 working hours');
  // «قبل ٤ أيام» seen on Thursday 12:00 → oldest end Saturday 12:00 → Sun..Thu 12:00 = 108 working hours.
  const thu26 = cairo('2026-11-26T12:00:00');
  const old = judgeFreshness(publicationInterval(parseRelativeAge('قبل ٤ أيام')!, thu26)!.earliestMs, thu26, NONE);
  assert.equal(old.fresh, false);
  assert.equal(old.workingHours, 108);
  // A cached label is never re-anchored: the same observation judged a day later is older.
  const later = judgeFreshness(iv.earliestMs, sunday10 + 24 * H, NONE);
  assert.equal(later.workingHours, 48);
  assert.equal(judgeFreshness(null, sunday10).fresh, false, 'no defensible date → never fresh');
  assert.equal(judgeFreshness(sunday10 - 11 * 24 * H, sunday10, new Set(['2026-11-12', '2026-11-15', '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19'])).expired, true, '> 10 calendar days is expired even if few working hours');
  // #161: a stated last day to apply decides instead of the age, for an ad of up to 45 days, and never makes it new.
  const printed = (days: number, left: number) => judgeFreshness(sunday10 - days * 24 * H, sunday10, NONE, sunday10 + left * H);
  assert.deepEqual([printed(24, 1), printed(24, 0), printed(3, -1), printed(46, 24)].map(f => f.expired), [false, true, true, true]);
  assert.equal(printed(24, 1).fresh, false);
  assert.equal(vacancyEarliestMs([{ earliestMs: 5 }, { earliestMs: null }, { earliestMs: 3 }]), 3, 'a repost never makes a vacancy newer');
  assert.equal(vacancyEarliestMs([{ earliestMs: null }]), null);
  console.log('✓ freshness: oldest bound, working hours only, holidays, no re-anchoring, 10-day cap');

  // ── Places: governorate and metro area separately ──
  assert.equal(resolvePlace('مطلوب محاسب للعمل بدبي، المقابلات بالقاهره').conflict, true);
  assert.equal(resolvePlace('فرصه عمل بجده').nonEgypt, true);
  assert.equal(resolvePlace('جنوب سيناء').governorate, 'south_sinai');
  const p = (t: string) => { const r = resolvePlace(t); return [r.governorate, r.metro, r.nonEgypt]; };
  assert.deepEqual(p('القاهرة     •  عبر LinkedIn'), ['cairo', 'greater_cairo', false]);
  assert.deepEqual(p('محافظة القاهرة‬'), ['cairo', 'greater_cairo', false]);
  assert.deepEqual(p('مدينه نصر، المنطقة الأولى، مدينة نصر'), ['cairo', 'greater_cairo', false]);
  assert.deepEqual(p('مصر الجديدة، المطار، قسم النزهة'), ['cairo', 'greater_cairo', false]);
  assert.deepEqual(p('مدينة القاهرة الجديدة'), ['cairo', 'greater_cairo', false]);
  assert.deepEqual(p('مدينة ٦ أكتوبر'), ['giza', 'greater_cairo', false]);
  assert.deepEqual(p('الجيزة، قسم العمرانية'), ['giza', 'greater_cairo', false]);
  assert.deepEqual(p('Smart Village'), ['giza', 'greater_cairo', false]);
  for (const district of ['القطامية', 'القطاميه', 'Katameya', '15 مايو', '١٥ مايو', 'المنيل', 'المطرية', 'التجمع الثالث']) {
    assert.deepEqual(p(district), ['cairo', 'greater_cairo', false], district);
  }
  for (const district of ['فيصل', 'New Giza']) assert.deepEqual(p(district), ['giza', 'greater_cairo', false], district);
  for (const brand of ['Mivida', 'Sodic', 'ميفيدا', 'سوديك']) assert.deepEqual(p(brand), [null, null, false], brand);
  assert.deepEqual(p('مدينة العبور'), ['qalyubia', 'greater_cairo', false]);
  assert.deepEqual(p('الإسكندرية'), ['alexandria', 'alexandria', false]);
  assert.deepEqual(p('Cairo or 6th of October'), [null, 'greater_cairo', false], 'two governorates, one metro');
  assert.deepEqual(p('Cairo or Alexandria'), [null, null, false], 'two metros → no metro');
  assert.deepEqual(p('الرياض، السعودية'), [null, null, true]);
  assert.deepEqual(p('Dubai, UAE'), [null, null, true]);
  assert.deepEqual(p('مصر'), [null, null, false], '"Egypt" alone is no city');
  assert.deepEqual(p('السلام عليكم، مطلوب محاسب'), [null, null, false], 'a greeting is not a district');
  assert.deepEqual(p('Mohamed Faisal, HR'), [null, null, false], 'a name is not a district');
  // Review B1: G3 «للمهندسين» is not Mohandessin; G4 «قطر» is a pipe diameter; G5 experience abroad; P15 street names.
  assert.deepEqual(p('فرصة عمل للمهندسين بالمعادي'), ['cairo', 'greater_cairo', false]);
  assert.deepEqual(p('مطلوب المهندسين التالية تخصصاتهم - الإسكندرية'), ['alexandria', 'alexandria', false]);
  assert.deepEqual(p('مهندس موقع شبكات مياه - مواسير قطر 500 مم - القاهرة'), ['cairo', 'greater_cairo', false]);
  assert.deepEqual(p('مطلوب مهندس مدني للعمل بالقاهرة - يفضل من لديه خبرة سابقة في السعودية'), ['cairo', 'greater_cairo', false]);
  assert.deepEqual(p('Lebanon Square, Mohandessin, Giza'), ['giza', 'greater_cairo', false]);
  assert.deepEqual(p('شارع العراق، المهندسين الجيزة'), ['giza', 'greater_cairo', false]);
  assert.deepEqual(p('للعمل بالقاهرة'), ['cairo', 'greater_cairo', false]);
  // Review B2 (G5, Q4): experience abroad is a requirement; an explicit "work in" abroad is a work place.
  assert.deepEqual(p('Civil Engineer in Cairo; experience on large projects in Saudi Arabia'), ['cairo', 'greater_cairo', false]);
  const riyadh = resolvePlace('Civil Engineer. Cairo head office. Experience required. Work in Riyadh. Send CV to jobs@acme.com.');
  assert.deepEqual([riyadh.governorate, riyadh.conflict], [null, true], 'an explicit foreign work place is never hidden by nearby experience wording');
  assert.equal(resolvePlace('Experience in KSA required. Work location: Riyadh').nonEgypt, true);
  // Review round 2, S2#10: the posting's own workplace beats the source's location metadata.
  {
    const cairo = resolvePlace('Cairo, Egypt');
    const w = (title: string, description = '') => { const r = reconcileWorkplace(cairo, title, description); return [r.governorate, r.metro, r.conflict]; };
    for (const place of ['Libya', 'Saudi Arabia', 'KSA', 'Riyadh', 'Jeddah', 'UAE', 'United Arab Emirates',
      'Dubai', 'Abu Dhabi', 'Qatar', 'Doha', 'Kuwait', 'Oman', 'Bahrain', 'Iraq', 'Jordan', 'ليبيا', 'السعودية',
      'بالرياض', 'بجدة', 'الإمارات', 'أبو ظبي', 'قطر', 'الدوحة', 'الكويت', 'عُمان', 'البحرين', 'العراق', 'الأردن']) {
      assert.deepEqual(w(`Façade Site Engineer - ${place}`), [null, null, true], place);
    }
    assert.deepEqual(w('Site Engineer — Cairo / Libya'), [null, null, true]);
    assert.deepEqual(w('Site Engineer', 'Interviews in Cairo. Work in Riyadh.'), [null, null, true]);
    assert.deepEqual(w('مهندس موقع', 'خبرة سابقة مطلوبة، للعمل بدبي'), [null, null, true]);
    assert.deepEqual(w('Site Engineer', 'Experience in KSA preferred. Work at Lebanon Square.'), ['cairo', 'greater_cairo', false]);
    assert.equal(reconcileWorkplace(resolvePlace(null), 'Site Engineer - Libya', '').nonEgypt, true);
    assert.deepEqual(w('Accountant – Alexandria Branch', 'Work location: Alexandria. Full-time on-site at our Alexandria branch.'), [null, null, true]);
    assert.deepEqual(w('Accountant', 'Full-time on-site at our Alexandria branch.'), [null, null, true]);
    assert.deepEqual(w('محاسب', 'مكان العمل: الإسكندرية'), [null, null, true]);
    assert.deepEqual(w('Accountant - 6th of October'), ['giza', 'greater_cairo', false], 'same metro: the workplace refines the governorate');
    assert.deepEqual(w('Accountant', 'Work location: Nasr City'), ['cairo', 'greater_cairo', false]);
    assert.deepEqual(w('Accountant', 'Our company was founded in Alexandria in 1990 and has offices in Tanta.'), ['cairo', 'greater_cairo', false],
      'company history is not workplace evidence');
    assert.deepEqual(w('Accountant', 'Head office in Alexandria. Work location: Cairo'), ['cairo', 'greater_cairo', false]);
    assert.deepEqual(w('Accountant', 'Work location: Cairo or Alexandria'), ['cairo', 'greater_cairo', false], 'two places in one phrase is no evidence');
    const job = reconcileWorkplace(cairo, 'Accountant – Alexandria Branch', '');
    assert.equal(placeMatches({ metro: 'greater_cairo', governorate: 'cairo', restrictToGovernorate: true }, job), false);
    const none = resolvePlace(null);
    assert.equal(reconcileWorkplace(none, 'Accountant', 'Our company was founded in Alexandria in 1990.'), none, 'nothing says where the work is: unchanged');
    assert.equal(reconcileWorkplace(none, 'Accountant – Alexandria Branch', '').governorate, 'alexandria', '#159: with no place from the source, the title decides');
  }
  assert.deepEqual(p('Location: Cairo, experience in Saudi Arabia preferred.'), ['cairo', 'greater_cairo', false], 'B3-R3: the nearer cue decides');
  assert.equal(resolvePlace('مهندس مدني للعمل بالسعودية').nonEgypt, true);
  // B4-S1: "working" right after "experience" describes the experience.
  assert.deepEqual(p('Civil Engineer in Cairo; experience working on Saudi projects required.'), ['cairo', 'greater_cairo', false]);
  assert.deepEqual(p('مهندس مدني بالقاهرة، خبرة العمل في السعودية مطلوبة'), ['cairo', 'greater_cairo', false]);
  assert.equal(resolvePlace('Experience required, work in Riyadh').nonEgypt, true, 'an explicit "work in" abroad still counts');
  const both = resolvePlace('شركة مصرية بالقاهرة تطلب مهندسين للعمل في الرياض');
  assert.deepEqual([both.governorate, both.nonEgypt, both.conflict], [null, false, true], 'Egyptian + foreign work place → unresolved, never allocated');
  assert.equal(placeMatches({ metro: 'greater_cairo', governorate: 'cairo' }, both), false);
  const nasr = { metro: 'greater_cairo' as const, governorate: 'cairo' as const };
  assert.equal(placeMatches(nasr, resolvePlace('مدينة ٦ أكتوبر')), true, 'Nasr City customer sees 6 October jobs');
  assert.equal(placeMatches({ ...nasr, restrictToGovernorate: true }, resolvePlace('مدينة ٦ أكتوبر')), false);
  assert.equal(placeMatches(nasr, resolvePlace('الإسكندرية')), false);
  assert.equal(placeMatches(nasr, resolvePlace('Riyadh')), false);
  console.log('✓ places: districts → governorate + metro; ambiguous/non-Egypt/names → null');

  // ── Roles (discipline) from real spike titles ──
  const cases: [string, string | null][] = [
    ['Financial Accountant - MENA', 'acc_general'],
    ['Junior Accountant/Admin Assistant (Cairo (CAI), EG, 33537)', 'acc_general'],
    ['Senior Accountant – Fixed Assets & Inventory', 'acc_general'],
    ['مطلوب محاسبين', 'acc_general'],
    ['Cost Accountant', 'acc_cost'],
    ['Internal Auditor', 'acc_audit'],
    ['Mechanical Site Engineer - Finishing & Fit Out', 'eng_mechanical'],
    ['Electrical BIM Engineer (Mid & Senior)', 'eng_electrical'],
    ['Senior Electrical Engineer - Technical Office & Site (PMO)', 'eng_electrical'],
    ['Senior Electrical Engineer - Technical Office', 'eng_electrical'],
    ['Technical Office Manager – MEP ( electrotechnical works )', 'eng_mep'],
    ['Civil Technical Office Engineer', 'eng_civil'],
    ['MEP Site Engineer', 'eng_mep'],
    ['Architectural Technical Office Engineer', 'eng_architect'], ['مهندس موقع معماري', 'eng_architect'],
    ['Technical Office Engineer – Ductwork', 'eng_mechanical'], ['Duct Site Engineer', 'eng_mechanical'],
    ['HVAC Technical Office Engineer', 'eng_mechanical'], ['مهندس مكتب فني تكييف', 'eng_mechanical'],
    ['مهندس موقع ميكانيكا', 'eng_mechanical'], ['مهندس مكتب فني كهرباء', 'eng_electrical'],
    ['Plumbing Site Engineer', 'eng_mep'], ['مهندس مكتب فني صحي', 'eng_mep'],
    ['Technical Office Engineer - Fire Fighting', 'eng_mep'], ['مهندس موقع مكافحة الحريق', 'eng_mep'],
    ['MEP Planning Engineer', 'eng_mep'], ['Quantity Surveyor – Plumbing', 'eng_mep'],
    ['HVAC Technician', 'trd_hvac'], ['Plumbing Foreman', null],
    ['Technical Office Engineer', 'eng_technical_office'], ['Structural Engineer', 'eng_civil'],
    ['Civil Site Engineer', 'eng_civil'],
    ['Civil Technical Office Manager', 'eng_civil'],
    ['MEP مكتب فني', 'eng_mep'],
    ['Civil Tender Manager', 'eng_civil'],
    ['Accountant - Civil Aviation Authority', 'acc_general'],
    ['Civil Society Coordinator', null],
    ['Civil', null],
    ['MEP', null],
    ['MEP Technician', null],
    ['Civil Technician', null],
    ['Site Accountant - Civil Works', 'acc_general'],
    ['Site Accountant - MEP Contractor', 'acc_general'],
    ['مهندس مدني', 'eng_civil'],
    ['Site Engineer', 'eng_site'],
    ['Technical Sales Engineer', 'eng_sales'],
    ['Architect', 'eng_architect'],
    ['Accounting Supervisor', 'acc_general'],
    ['مشرف حسابات', 'acc_general'],
    ['Cost Accounting Manager', 'acc_cost'],
    ['External Audit Director', 'acc_audit'],
    ['Planning Engineer ( Site Based )', 'eng_planning'],
    ['مهندس حصر كميات (Quantity Surveying Engineer)', 'eng_qs'],
    ['مهندس مناقصات', 'eng_technical_office'],
    ['Presales Engineer – Wiring Devices', 'eng_sales'],
    ['Sales & Business Development Engineer – MEP', 'eng_sales'],
    ['MEP Engineer', 'eng_mep'],
    ['Tax Accountant', 'acc_tax'], ['محاسب ضرائب', 'acc_tax'], ['ضرائب', 'acc_tax'],
    ['Accounts Payable Accountant', 'acc_ap_ar'], ['محاسب موردين', 'acc_ap_ar'],
    ['Accounts Receivable', 'acc_ap_ar'], ['AP/AR Accountant', 'acc_ap_ar'],
    ['Credit Accountant', 'acc_ap_ar'], ['Collection Accountant', 'acc_ap_ar'],
    ['محاسب عملاء', 'acc_ap_ar'], ['حسابات دائنة/مدينة', 'acc_ap_ar'],
    ['Treasury Specialist', 'acc_treasury'], ['محاسب خزينة', 'acc_treasury'], ['Cash Management', 'acc_treasury'],
    ['Payroll Accountant', 'acc_payroll'], ['محاسب مرتبات', 'acc_payroll'], ['محاسب أجور', 'acc_payroll'],
    ['Inventory Accountant', 'acc_inventory'], ['محاسب مخازن', 'acc_inventory'], ['Stock Accountant', 'acc_inventory'],
    ['Warehouse Accountant', 'acc_inventory'], ['محاسب مخزون', 'acc_inventory'],
    ['Financial Analyst', 'acc_financial_analyst'], ['محلل مالي', 'acc_financial_analyst'],
    ['FP&A Analyst', 'acc_financial_analyst'], ['Budgeting Analyst', 'acc_financial_analyst'],
    ['Chief Accountant', 'acc_chief'], ['رئيس حسابات', 'acc_chief'], ['Finance Manager', 'acc_chief'],
    ['Financial Manager', 'acc_chief'], ['Financial Controller', 'acc_chief'], ['Accounting Manager', 'acc_chief'],
    ['CFO', 'acc_chief'], ['مدير حسابات', 'acc_chief'], ['مدير مالي', 'acc_chief'], ['مراقب مالي', 'acc_chief'],
    ['MEP Design Engineer', 'eng_mep'], ['مهندس MEP', 'eng_mep'], ['Plumbing Engineer', 'eng_mep'], ['مهندس صحي', 'eng_mep'],
    ['Planning & Cost Control', 'eng_planning'], ['مهندس تخطيط ومتابعة', 'eng_planning'],
    ['Cost Control Engineer', 'eng_planning'], ['Project Control Engineer', 'eng_planning'],
    ['Quantity Surveyor', 'eng_qs'], ['مهندس حصر', 'eng_qs'], ['QS Engineer', 'eng_qs'], ['حصر كميات', 'eng_qs'],
    ['QA/QC Engineer', 'eng_qaqc'], ['مهندس جودة', 'eng_qaqc'], ['Quality Assurance Engineer', 'eng_qaqc'],
    ['Quality Control Engineer', 'eng_qaqc'], ['Quality Engineer', 'eng_qaqc'], ['مهندس مراقبة جودة', 'eng_qaqc'],
    ['HSE Engineer', 'eng_hse'], ['مهندس سلامة', 'eng_hse'], ['Health and Safety Engineer', 'eng_hse'], ['سلامة وصحة مهنية', 'eng_hse'],
    ['Maintenance Engineer', 'eng_maintenance'], ['مهندس صيانة', 'eng_maintenance'], ['Facility Maintenance', 'eng_maintenance'],
    ['Production Engineer', 'eng_production'], ['مهندس إنتاج', 'eng_production'], ['Process Engineer', 'eng_production'],
    ['Industrial Engineer', 'eng_industrial'], ['Manufacturing Engineer', 'eng_production'], ['مهندس صناعي', 'eng_industrial'], ['مهندس عمليات', 'eng_production'],
    ['Project Engineer', 'eng_project'], ['مهندس مشروعات', 'eng_project'], ['Projects Engineer', 'eng_project'], ['مهندس مشروع', 'eng_project'],
    ['Electrical Maintenance Engineer', 'eng_electrical'], ['QA/QC Civil Engineer', 'eng_civil'],
    ['Electrical Sales Engineer', 'eng_electrical'], ['MEP Mechanical Engineer', 'eng_mechanical'],
    ['Electrical Technician', 'trd_electrician'],
    ['Mechanical Foreman', null],
    ['Electrical Operator', null],
    ['Mechanical Draftsman', null],
    ['Electrical Draughtsman', null],
    ['فني كهرباء', 'trd_electrician'],
    ['فورمان ميكانيكا', null],
    ['مشغل ميكانيكا', null],
    ['رسام معماري', null],
    ['Mechanical', 'eng_mechanical'],
    ['Electrical', 'eng_electrical'],
    ['Elec Eng', 'eng_electrical'],
    ['Electrical Technician / Electrical Engineer', 'eng_electrical'],
    ['Mechanical Foreman / Mechanical Site Engineer', 'eng_mechanical'],
    ['فني كهرباء / مهندس كهرباء', 'eng_electrical'],
    ['Senior C++ Engineer', null],
    ['Junior Inventory Ordering & Night Audit Travel Agent', null],
    ['Installation Engineer', null],
    // Phase M: new disciplines, including real formerly unclassified source titles.
    ['Agricultural Engineer', 'eng_agri'], ['Agriculture Engineer', 'eng_agri'], ['Agronomist', 'eng_agri'],
    ['Agronomy Engineer', 'eng_agri'], ['Horticulture Engineer', 'eng_agri'],
    ['Landscape Engineer', 'eng_agri'], ['Farm Engineer', 'eng_agri'], ['Agriculture Quality Manager', 'eng_agri'],
    ['مهندس زراعي', 'eng_agri'], ['هندسة زراعية', 'eng_agri'], ['مهندس زراعة', 'eng_agri'],
    ['مهندس لاندسكيب', 'eng_agri'], ['مهندس بساتين', 'eng_agri'],
    ['Telecommunications Engineer', 'eng_telecom'], ['Telecom Engineer', 'eng_telecom'],
    ['Telecom Installation Engineer (Railway Construction)', 'eng_telecom'],
    ['Drive Test Engineer', 'eng_telecom'], ['CS Core / IMS / SVC Engineer', 'eng_telecom'],
    ['Communications Engineer', 'eng_telecom'], ['Electronics Engineer', 'eng_telecom'],
    ['RF Engineer', 'eng_telecom'], ['Transmission Engineer', 'eng_telecom'],
    ['Core Network Engineer', 'eng_telecom'], ['IT Network Engineer', 'eng_telecom'],
    ['مهندس اتصالات', 'eng_telecom'], ['مهندس إلكترونيات', 'eng_telecom'], ['اتصالات والكترونيات', 'eng_telecom'],
    ['Interior Designer', 'eng_interior'], ['Interior Design Engineer', 'eng_interior'],
    ['Interior Design Senior Engineer', 'eng_interior'], ['Fit-Out Engineer', 'eng_interior'],
    ['Finishing Engineer', 'eng_interior'], ['مطلوب مهندسين تنفيذ تشطيبات', 'eng_interior'],
    ['مهندس ديكور', 'eng_interior'], ['مهندس تشطيبات', 'eng_interior'], ['تصميم داخلي', 'eng_interior'],
    ['Interior Architect', 'eng_architect'],
    ['Automation Engineer', 'eng_automation'], ['Mechatronics Engineer', 'eng_automation'],
    ['Software Test Automation Engineer', 'tech_qa'], ['QA Automation Engineer', 'tech_qa'],
    ['PLC Automation Engineer', 'eng_automation'], ['Software PLC Automation Engineer', 'eng_automation'],
    ['Executive Process Automation Engineer', null], ['Instrumentation Engineer', 'eng_automation'],
    ['Control Engineer', 'eng_automation'], ['PLC Engineer', 'eng_automation'],
    // S2#8: a non-industrial word before «control» is another trade; seniority and industrial words keep automation.
    ['Pest Control Engineer', null], ['Pest Control Systems Engineer', null], ['Access Control Engineer', null],
    ['Credit Control Engineer', null], ['Production Control Engineer', null],
    ['Senior Control Engineer', 'eng_automation'], ['Process Control Engineer', 'eng_automation'],
    ['Instrumentation & Control Engineer', 'eng_automation'], ['Lead Control Engineer - Oil & Gas', 'eng_automation'],
    ['SCADA Engineer', 'eng_automation'], ['I&C Engineer', 'eng_automation'],
    ['مهندس ميكاترونكس', 'eng_automation'], ['مهندس تحكم', 'eng_automation'], ['مهندس أجهزة دقيقة', 'eng_automation'],
    ['Lean Manufacturing Engineer', 'eng_industrial'], ['Lean Engineer', 'eng_industrial'],
    ['Continuous Improvement Engineer', 'eng_industrial'], ['Process Improvement Engineer', 'eng_industrial'],
    ['هندسة صناعية', 'eng_industrial'],
    ['Agriculture Sales Representative', 'sales_rep'], ['Network Marketing', null], ['Landscape Labor', null],
    ['Automation Sales Representative', 'sales_rep'], ['Agriculture Accountant', 'acc_general'],
    ['Automation Accountant', 'acc_general'], ['Industrial Accountant', 'acc_general'],
    ['Instrumentation Technician', null], ['Telecom Technician', null], ['فني اتصالات', null],
    ['Electrical & Instrumentation Technician', null], ['Agricultural Technician', null],
    ['Landscape Operator', null], ['Mechatronics Technician', null], ['Finishing Foreman', null],
    ['فني أجهزة دقيقة', null], ['فني ميكاترونكس', null], ['رسام ديكور', null],
    ['Network', null], ['Agriculture', null], ['Landscape', null], ['Automation', null],
    ['Telecom', null], ['Instrumentation', null], ['Industrial', null],
    ['Irrigation Engineer', null], ['مهندس ري', null],
  ];
  for (const [title, want] of cases) assert.equal(classifyRole(title), want, title);
  console.log('✓ roles: titles → canonical discipline, most specific first; unknown → null');

  // ── S10: search parameters only from canonical ids ──
  assert.deepEqual(buildJSearchParams('eng_civil', 'greater_cairo', 'today'), {
    query: 'civil engineer jobs in Cairo', country: 'eg', date_posted: 'today', num_pages: 1,
  });
  for (const [r, c, w] of [['محمد أحمد محاسب', 'greater_cairo', 'today'], ['eng_civil', 'Nasr City', 'today'], ['eng_civil', 'greater_cairo', 'all']]) {
    assert.throws(() => buildJSearchParams(r, c, w), /unknown/, `${r}/${c}/${w}`);
  }
  assert.throws(() => buildJSearchParams('eng_civil', 'greater_cairo', 'today', 9), /pages/);
  assert.equal(PHASE_B_SEED.length, 19, '15 roles in Cairo, 4 in Alexandria (#159)');
  assert.deepEqual(JSEARCH_SEED_ROLE_IDS, ['acc_general', 'acc_cost', 'acc_audit', 'eng_civil', 'eng_architect',
    'eng_mechanical', 'eng_electrical', 'eng_site', 'eng_technical_office', 'eng_sales', 'eng_agri', 'eng_telecom', 'eng_interior', 'eng_automation', 'eng_industrial']);
  assert.deepEqual([...new Set(PHASE_B_SEED.map(s => s.roleId))], [...JSEARCH_SEED_ROLE_IDS]);
  assert.equal(new Set(SANAD_ROLE_IDS).size, SANAD_ROLE_IDS.length);
  assert.equal(SANAD_ROLE_IDS.length, 96, '30 engineering/accounting roles + 42 in the Dec 17 tracks + 22 of #146 + sewing (#164) + weaving (#165)');
  assert.equal(SANAD_ROLE_IDS.filter(id => SANAD_ROLES[id].track === 'accounting').length, 10);
  assert.equal(SANAD_ROLE_IDS.filter(id => SANAD_ROLES[id].track === 'engineering').length, 20);
  for (const id of SANAD_ROLE_IDS) assert.equal(classifyRole(SANAD_ROLES[id].queryEn), id);
  // Phase M review: a new specialty's bare sector word never beats a function role.
  for (const [title, want] of [
    ['Quality Control Engineer', 'eng_qaqc'], ['Document Control Engineer', null],
    ['Planning Engineer - Finishing Works', 'eng_planning'], ['QC Engineer - Finishing', 'eng_qaqc'],
    ['HSE Engineer - Telecom Projects', 'eng_hse'], ['Project Engineer - Fit Out', 'eng_project'],
    ['Maintenance Engineer - Automation', 'eng_maintenance'], ['Sales Engineer - Automation', 'eng_sales'],
    ['Site Engineer - Finishing', 'eng_site'], ['Technical Office Engineer - Finishing', 'eng_technical_office'],
    ['مهندس موقع تشطيبات', 'eng_site'], ['Network Engineer', 'eng_telecom'], ['مهندس تشطيبات', 'eng_interior'],
    ['Control Systems Engineer', 'eng_automation'], ['Lean Manufacturing Engineer', 'eng_industrial'],
    // Final test, Dec 16: a telecom site/project engineer is telecom, never a civil «نفس تخصصك».
    ['Hiring Now – Telecom Site Engineer — 📍 Location: Cairo — Requirements:', 'eng_telecom'],
    ['Telecom Site Engineer', 'eng_telecom'], ['RF Site Engineer', 'eng_telecom'], ['BTS Site Engineer', 'eng_telecom'],
    ['FTTH Site Engineer', 'eng_telecom'], ['Site Engineer (Telecom)', 'eng_telecom'], ['مهندس موقع اتصالات', 'eng_telecom'],
    ['Telecom Project Engineer', 'eng_telecom'], ['Fiber Optics Project Engineer', 'eng_telecom'],
    ['Site Engineer', 'eng_site'], ['Civil Site Engineer', 'eng_civil'], ['Water Network Site Engineer', 'eng_site'],
    ['Transmission Line Site Engineer', 'eng_site'], ['Electrical Site Engineer', 'eng_electrical'],
  ] as const) assert.equal(classifyRole(title), want, title);
  for (const [title, want] of [
    ['Hiring Now – Telecom Site Engineer — 📍 Location: Cairo — Requirements:', 'Telecom Site Engineer'],
    ['Hiring Now: Planning Engineer — El Mansour Development is looking for a Planning Engineer — Requirements:', 'Planning Engineer'],
    ["We're hiring - Site Engineer", 'Site Engineer'], ['Now Hiring Civil Engineer', 'Civil Engineer'],
    ['مطلوب مهندس مدني — للعمل بالتجمع', 'مطلوب مهندس مدني'], ['Hiring Manager', 'Hiring Manager'],
    ['Accountant', 'Accountant'], ['Hiring Now', 'Hiring Now'],
  ] as const) assert.equal(displayJobTitle(title), want, title);
  console.log('✓ S10: queries built from canonical ids only; free text refused');

  // ── Seniority ──
  const s: [string, string, number?][] = [
    ['Accountant with 3-5 years of experience', 'mid_3_5'],
    ['خبرة من ٣ إلى ٥ سنوات', 'mid_3_5'],
    ['خبرة لا تقل عن 5 سنوات', 'senior_5_plus'],
    ['2+ years of experience', 'junior_1_3'],
    ['5 سنوات خبرة في المقاولات', 'senior_5_plus'],
    ['خبرة سنتين', 'junior_1_3'],
    ['حديث التخرج', 'fresh_grad'],
    ['Senior Accountant', 'senior_5_plus'],
    ['Junior Accountant', 'junior_1_3'],
    ['Accountant', 'unspecified'],
    ['Registration 300 EGP', 'unspecified'],
    ['anything', 'mid_3_5', 4],
    // Review G11: an age limit or company history is not experience.
    ['مطلوب مهندسين حديثي التخرج السن لا يزيد عن 25 سنة', 'fresh_grad'],
    ['شركة تعمل منذ 20 عاما تطلب محاسب', 'unspecified'],
    ['السن من 22 إلى 30 سنة', 'unspecified'],
    ['خبرة سنة\nالسن من 18 إلى 35 سنة', 'junior_1_3'], ['خبرة سنتان\nالسن حتى 40 سنة', 'junior_1_3'], ['يفضل الخبرة، السن حتى 40 سنة', 'unspecified'], ['خبرة عامة', 'unspecified'],
  ];
  for (const [text, want, minYears] of s) assert.equal(extractSeniority(text, minYears), want, text);
  assert.deepEqual(['Senior Civil Engineer', 'Junior Accountant', 'Civil Engineer', 'مدير حسابات'].map(titleSeniority), ['senior', 'junior', 'any', 'senior']);
  console.log('✓ seniority: experience-anchored years only; age/company history ignored; title seniority');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
