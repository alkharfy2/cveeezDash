import './sanad-test-guard';
// Dec 17: Sanad serves eight tracks (engineering, accounting + six from the 2026 Egypt demand research); Dec 24: five more (#146).
import assert from 'node:assert/strict';
import { classifyRole, SANAD_ROLE_IDS, SANAD_ROLES, WORKER_TRACKS } from '../sanad/jobs/roles';
import { ROLE_LABEL_AR } from '../sanad/match/reasons';
import { TANQEEB_ROLE_SLUGS, tanqeebListingUrls } from '../sanad/sources/tanqeeb';
import { dailyListingSlice, workingDayIndex } from '../sanad/jobs/collect-tanqeeb';
import { fairShareByTrack } from '../sanad/alloc/snapshot';
import { DEFAULT_SANAD_PLANS, offerTerms, parseSanadPlansConfig, priceTextAr } from '../sanad/plans/config';
import { guaranteeTypeFor, type SanadPlan } from '../sanad/plans/types';
import { isSanadTrack, SANAD_TRACK_IDS, SANAD_TRACK_LABEL_AR, SANAD_TRACK_PLAN_PREFIX } from '../sanad/tracks';

// ── Every role is reachable, labelled and collectable ──
for (const id of SANAD_ROLE_IDS) {
  const role = SANAD_ROLES[id];
  assert.ok(isSanadTrack(role.track), `${id} track`);
  // A role missing from the classification order could never be returned: its own query must reach it.
  assert.equal(classifyRole(role.queryEn), id, `${id} queryEn «${role.queryEn}»`);
  assert.ok(ROLE_LABEL_AR[id]?.trim(), `${id} Arabic label`);
  const slugs = (TANQEEB_ROLE_SLUGS as Record<string, { en: string; ar?: string }>)[id];
  // The #146 roles came after Tanqeeb was paused: no slugs, no pages.
  if (WORKER_TRACKS.has(role.track) || id === 'scm_worker') { assert.equal(slugs, undefined, `${id} has no Tanqeeb slug`); assert.ok(role.queryAr, `${id} Arabic query`); continue; }
  assert.ok(slugs?.en, `${id} Tanqeeb slug`);
  // Every new-track role was paired from both sitemaps.
  if (!['engineering', 'accounting'].includes(role.track)) assert.ok(slugs.ar, `${id} Arabic Tanqeeb slug`);
}
for (const track of SANAD_TRACK_IDS) {
  assert.ok(SANAD_ROLE_IDS.some((id) => SANAD_ROLES[id].track === track), `${track} has roles`);
  assert.ok(SANAD_TRACK_LABEL_AR[track] && SANAD_TRACK_PLAN_PREFIX[track].startsWith('sanad_'), `${track} label/prefix`);
}
assert.equal(new Set(Object.values(SANAD_TRACK_PLAN_PREFIX)).size, SANAD_TRACK_IDS.length, 'plan prefixes are distinct');
console.log('✓ tracks: every role is reachable, labelled and has Tanqeeb pages');

// ── Real titles → role (probe of prod sanad_postings + the research list) ──
const TITLES: [string, string | null][] = [
  // Disciplines and accounting keep winning over the new function tracks.
  ['QA/QC Engineer', 'eng_qaqc'], ['QA Engineer', 'eng_qaqc'], ['Sales Engineer', 'eng_sales'],
  ['Network Engineer', 'eng_telecom'], ['Mechanical Engineer', 'eng_mechanical'], ['Civil Site Engineer', 'eng_civil'],
  ['Technical Office Engineer', 'eng_technical_office'], ['Planning Engineer', 'eng_planning'], ['Architect', 'eng_architect'],
  ['محاسب مبيعات', 'acc_general'], ['Warehouse Accountant', 'acc_inventory'], ['Accountant', 'acc_general'],
  ['Payroll Specialist', 'acc_payroll'], ['Tax Accountant', 'acc_tax'], ['Financial Analyst', 'acc_financial_analyst'],
  // Tech names its field outright.
  ['Software QA Engineer', 'tech_qa'], ['Software QC -Testing Engineer', 'tech_qa'], ['Manual Software Testing', 'tech_qa'],
  ['Network Security Engineer', 'tech_security'], ['SOC Analyst Level I', 'tech_security'],
  ['Backend Developer', 'tech_backend'], ['.NET Developer', 'tech_backend'], ['PHP Laravel Developer', 'tech_backend'],
  ['Frontend Developer', 'tech_frontend'], ['React Developer', 'tech_frontend'], ['Flutter Developer', 'tech_mobile'],
  ['Android Developer', 'tech_mobile'], ['Full Stack Developer', 'tech_software'], ['Software Engineer', 'tech_software'],
  ['Software Architect', 'tech_software'], ['DevOps Engineer', 'tech_devops'], ['Cloud Engineer', 'tech_devops'],
  ['Data Analyst', 'tech_data'], ['Power BI Developer', 'tech_data'], ['Data Scientist', 'tech_ai'],
  ['Machine Learning Engineer', 'tech_ai'], ['Odoo Developer', 'tech_erp'], ['SAP Consultant', 'tech_erp'],
  ['UI/UX Designer', 'tech_uiux'], ['Scrum Master', 'tech_pm'], ['IT Project Manager', 'tech_pm'],
  ['IT Support Specialist', 'tech_support'], ['Help Desk Engineer', 'tech_support'], ['System Administrator', 'tech_support'],
  // Customer service and call center (telesales lives here, not in sales).
  ['Customer Service Representative', 'cs_agent'], ['Call Center Agent', 'cs_agent'], ['خدمة عملاء', 'cs_agent'],
  ['موظف خدمة عملاء', 'cs_agent'], ['كول سنتر', 'cs_agent'], ['Social Media Moderator', 'cs_agent'],
  ['Customer Service & Sales', 'cs_agent'], ['Collection Agent', 'cs_agent'], ['Telesales', 'cs_telesales'],
  ['Telesales Agent - English', 'cs_telesales'], ['Call Center Team Leader', 'cs_team_leader'],
  ['German Speaking Customer Service', 'cs_multilingual'], ['Technical Support Representative', 'cs_technical_support'],
  // Sales.
  ['Sales Representative', 'sales_rep'], ['مندوب مبيعات', 'sales_rep'], ['Sales Executive', 'sales_rep'],
  ['Inside Sales', 'sales_rep'], ['مندوب تسويق', 'sales_rep'], ['Sales & Marketing Specialist', 'sales_rep'],
  ['Medical Representative', 'sales_medical_rep'], ['Real Estate Sales Consultant', 'sales_real_estate'],
  ['Property Consultant', 'sales_real_estate'], ['Key Account Manager', 'sales_key_account'],
  ['Business Development Manager', 'sales_key_account'], ['Sales Manager', 'sales_manager'], ['Area Sales Manager', 'sales_manager'],
  ['Sales Coordinator', 'sales_coordinator'], ['Retail Sales Associate', 'sales_retail'], ['Showroom Sales', 'sales_retail'],
  // Marketing and design.
  ['Marketing Specialist', 'mkt_general'], ['Brand Manager', 'mkt_general'], ['Digital Marketing Specialist', 'mkt_digital'],
  ['Media Buyer', 'mkt_digital'], ['SEO Specialist', 'mkt_digital'], ['Social Media Specialist', 'mkt_social'],
  ['Content Writer', 'mkt_content'], ['Copywriter', 'mkt_content'], ['Graphic Designer', 'mkt_design'],
  ['Motion Graphics Designer', 'mkt_video'], ['Video Editor', 'mkt_video'],
  // HR and administration.
  ['HR Specialist', 'hr_specialist'], ['HR Generalist', 'hr_specialist'], ['Analyst, HRIS Support', 'hr_specialist'],
  ['Recruiter', 'hr_recruiter'], ['Talent Acquisition Specialist', 'hr_recruiter'], ['HR Manager', 'hr_manager'],
  ['Office Manager', 'adm_office'], ['Executive Assistant', 'adm_office'], ['Secretary', 'adm_office'],
  ['Receptionist', 'adm_reception'], ['Front Desk Agent', 'adm_reception'], ['Data Entry', 'adm_data_entry'],
  // Procurement, supply chain, logistics, warehouses.
  ['Purchasing Specialist', 'scm_procurement'], ['Procurement Engineer', 'scm_procurement'], ['مشتريات', 'scm_procurement'],
  ['Supply Chain Planner', 'scm_supply_chain'], ['Logistics Coordinator', 'scm_logistics'],
  ['Import Export Specialist', 'scm_logistics'], ['Warehouse Supervisor', 'scm_warehouse'], ['Store Keeper', 'scm_warehouse'],
  ['أمين مخزن', 'scm_warehouse'],
  // A project/product manager with no field is administration (owner 7-ب); a field decides first.
  ['Project Manager', 'adm_project'], ['Product Manager', 'adm_project'], ['Senior Program Manager', 'adm_project'],
  ['Project Coordinator', 'adm_project'], ['مدير مشروعات', 'adm_project'], ['مطلوب مدير مشروع', 'adm_project'],
  ['Project Manager - Software House', 'tech_pm'], ['Digital Product Manager', 'tech_pm'], ['IT Project Manager', 'tech_pm'],
  ['Marketing Project Manager', 'mkt_general'], ['Supply Chain Project Manager', 'scm_supply_chain'],
  ['Construction Project Manager', null], ['Project Manager - Fit-Out', null], ['MEP Project Manager', null],
  ['مدير مشروع مقاولات', null], ['Project Manager (Civil Engineer)', 'eng_civil'], ['Project Engineer', 'eng_project'],
  // Prod titles (Dec 17 diff of sanad_postings).
  ['Project Manager – Tailings', null],
  ['We\'re Hiring | #Senior_Project_Manager📢 — A leading Engineering Services Company is seeking an experienced Senior Project Manager', null],
  ['📡 Associate Security Project Manager | Orange Business — 📍 Heliopolis / Cairo, Egypt', 'tech_pm'],
  ['📡 Project Coordinator — Core Network & Data Center Projects — 🏢 Afro Egypt', 'tech_pm'],
  ['WE ARE HIRING | Project Manager — Location: New Administrative Capital', 'adm_project'],
  // Still outside Sanad (healthcare, teaching); technicians, drivers and kitchens are in since #146.
  ['Electrical Technician', 'trd_electrician'], ['Driver', 'drv_driver'], ['Nurse', null], ['Chef', 'hsp_chef'], ['Pharmacist', null],
  ['Teacher', null], ['Cashier', 'hsp_cashier'], ['Product Designer', null],
  // Codex adversarial review, Dec 17 (every row reproduced on the first build).
  ['Accountant – SAP FICO experience required', 'acc_general'],
  ['Technical Sales Engineer – Network Security', 'eng_sales'],
  ['مهندس دعم فني كهرباء', 'eng_electrical'],
  ['Front-End Loader Operator', 'drv_heavy'], ['Warehouse Driver', 'drv_driver'], ['مطلوب عمال مخازن', 'scm_worker'], ['Warehouse Worker', 'scm_worker'],
  ['IT Technician', 'tech_support'], ['Data Entry Operator', 'adm_data_entry'], ['Call Center Operator', 'cs_agent'],
  ['Hiring a Driver — Cairo — apply at sales@example.com', 'drv_driver'], ['مطلوب سائق — شركة تسويق عقاري', 'drv_driver'],
  ['Project Manager (On-site)', 'adm_project'], ['Project Manager – IT Infrastructure', 'tech_pm'],
  ['Technical Project Manager – Construction', null], ['مدير مشروع إنشاءات', null],
  ['Project Manager — Send it to HR', 'adm_project'],
  ['Head of HR', 'hr_manager'], ['Head of Recruitment', 'hr_recruiter'],
  ['مدير حسابات العملاء', 'sales_key_account'], ['محاسب حسابات العملاء', 'acc_general'],
  ['Data Warehouse Developer', 'tech_data'],
  ['موظف مبيعات عبر الهاتف', 'cs_telesales'], ['مندوب مبيعات بالتليفون', 'cs_telesales'],
  // Codex's focused re-review of those fixes (Dec 17 evening).
  ['Financial Analyst - Data Warehouse', 'acc_financial_analyst'], ['مدير حسابات العملاء والموردين', 'acc_chief'],
  ['Sales Representative – Driver’s License Required', 'sales_rep'], ['HR Manager - Labor Relations', 'hr_manager'],
  ['Software Engineer – Accounting Systems', 'tech_software'], ['Project Manager - Data Center Construction', null],
  ['Site Project Manager', null], ['Onsite Project Manager', 'adm_project'], ['Teacher — HTTPS://example.com/sales', null],
];
for (const [title, role] of TITLES) assert.equal(classifyRole(title), role, title);

// Prod titles a function word must not pull out of engineering (Dec 17 diff of sanad_postings).
const NOT_FUNCTION = [
  '📡 Front Office IPBB Engineer — 🏢 SIS Global — 📍 Giza, Egypt (on-site, rotational shifts)',
  'Senior Systems Engineer Logistics (Onsite)', 'After-Sales Service Engineer',
  '📡 Incident Management Engineer (German Speaker) — VOIS — 🏢 Vodafone (VOIS), Technology',
];
for (const title of NOT_FUNCTION) {
  const role = classifyRole(title);
  assert.ok(role === null || ['engineering', 'tech'].includes(SANAD_ROLES[role].track), `${title} → ${role}`);
}
assert.equal(classifyRole('📡 BO CS Core L1 Engineer — Huawei Core Network — 🏢 Huawei (through H-Partners) — recruiter is Huawei\'s Egypt HR partner'), 'eng_telecom');
// A recruitment agency's name is not an HR vacancy; «تكلفة المبيعات» is accounting vocabulary, not a sales job.
assert.equal(classifyRole('R — AL TAYAR — For Recruitment & Human Resources'), null);
assert.equal(classifyRole('إنفراد — للتوظيف و استشارات الموارد البشرية — ENFRAD FOR RECRUITMENT'), null);
assert.equal(classifyRole('لو اتحسبت غلط، الغلط هيوصل لتكلفة المبيعات، وللأرباح'), null);
assert.equal(classifyRole('Senior Financial and Business Analyst'), null);
console.log(`✓ tracks: ${TITLES.length + NOT_FUNCTION.length + 5} titles classify as expected`);

// ── Plans: a stored doc from before the new tracks still parses; new tracks get default seats/targets ──
const stored = structuredClone(DEFAULT_SANAD_PLANS) as unknown as Record<string, unknown>;
stored.plans = DEFAULT_SANAD_PLANS.plans.filter((p) => p.track === 'engineering' || p.track === 'accounting');
stored.seats = { engineering: 12, accounting: 9 };
stored.guarantee = { ...DEFAULT_SANAD_PLANS.guarantee, target: { engineering: 40, accounting: 25 } };
const parsed = parseSanadPlansConfig(stored);
assert.equal(parsed.ok, true, JSON.stringify(parsed));
if (parsed.ok) {
  assert.deepEqual([parsed.config.seats.engineering, parsed.config.seats.accounting, parsed.config.seats.sales], [12, 9, 20]);
  assert.deepEqual([parsed.config.guarantee.target.engineering, parsed.config.guarantee.target.customer_service], [40, 30]);
  for (const track of SANAD_TRACK_IDS) assert.equal(typeof parsed.config.seats[track], 'number', `seats.${track}`);
}
// New tracks sell at the accounting price (owner 4-ب): the defaults mirror the unpriced default accounting plans …
const defaultAcc = (returning: boolean) => DEFAULT_SANAD_PLANS.plans.find((p) => p.id === (returning ? 'sanad_acc_30d_returning' : 'sanad_acc_30d'))!;
for (const plan of DEFAULT_SANAD_PLANS.plans) {
  if (plan.track !== 'engineering' && plan.track !== 'accounting') assert.equal(plan.priceEgp, defaultAcc(plan.returning).priceEgp, plan.id);
  assert.ok(plan.id.startsWith(SANAD_TRACK_PLAN_PREFIX[plan.track]), plan.id);
}
// … and a stored config without them (production, Dec 17) gets them priced from ITS accounting plans.
const prodLike = structuredClone(stored) as { plans: { id: string; priceEgp: number | null }[] };
prodLike.plans.find((p) => p.id === 'sanad_acc_30d')!.priceEgp = 990;
prodLike.plans.find((p) => p.id === 'sanad_acc_30d_returning')!.priceEgp = 750;
const inherited = parseSanadPlansConfig(prodLike);
assert.equal(inherited.ok, true);
if (inherited.ok) {
  for (const track of SANAD_TRACK_IDS.filter((t) => t !== 'engineering' && t !== 'accounting')) {
    const trackPlans: SanadPlan[] = inherited.config.plans.filter((p: SanadPlan) => p.track === track);
    assert.deepEqual(trackPlans.map((p) => [p.id, p.priceEgp, p.active]),
      [[`${SANAD_TRACK_PLAN_PREFIX[track]}30d`, 990, true], [`${SANAD_TRACK_PLAN_PREFIX[track]}30d_returning`, 750, true]], track);
  }
  assert.match(priceTextAr(inherited.config, 'sales') ?? '', /990 جنيه[\s\S]*750 جنيه/);
  // A track the owner already priced keeps its own plans; parsing again changes nothing.
  const own = structuredClone(inherited.config);
  own.plans.find((p) => p.id === 'sanad_sales_30d')!.priceEgp = 1200;
  const again = parseSanadPlansConfig(own);
  assert.ok(again.ok && again.config.plans.find((p) => p.id === 'sanad_sales_30d')!.priceEgp === 1200);
  assert.ok(again.ok && again.config.plans.length === inherited.config.plans.length);
  // Stored eng/acc plans are untouched.
  assert.deepEqual(inherited.config.plans.slice(0, prodLike.plans.length).map((p) => p.priceEgp), prodLike.plans.map((p) => p.priceEgp));
}
// Accounting not on sale (no active priced 30-day plan) → the new tracks stay unpriced, never priced from engineering.
const noAcc = structuredClone(stored) as { plans: { track: string; active: boolean }[] };
noAcc.plans.filter((p) => p.track === 'accounting').forEach((p) => { p.active = false; });
const noAccParsed = parseSanadPlansConfig(noAcc);
assert.ok(noAccParsed.ok && noAccParsed.config.plans.filter((p) => p.track === 'sales').every((p) => p.priceEgp === null));
// #146: production stores eight tracks, each with a week's trial. The five new fields make the same offer from the first read.
const live = structuredClone(DEFAULT_SANAD_PLANS), eight = SANAD_TRACK_IDS.filter((t) => !WORKER_TRACKS.has(t));
live.plans = eight.flatMap((track): SanadPlan[] => [
  { id: `${SANAD_TRACK_PLAN_PREFIX[track]}30d`, track, labelAr: `سند ${track} – 30 يوم`, priceEgp: 900, durationDays: 30, returning: false, active: true },
  { id: `${SANAD_TRACK_PLAN_PREFIX[track]}30d_returning`, track, labelAr: `سند ${track} – تجديد أو عميل سابق`, priceEgp: 750, durationDays: 30, returning: true, active: true },
  { id: `${SANAD_TRACK_PLAN_PREFIX[track]}7d`, track, labelAr: `سند ${track} – أسبوع تجربة`, priceEgp: 250, durationDays: 7, returning: false, active: true, trial: { jobs: 7, maxExtensions: 1 } },
]);
const thirteen = parseSanadPlansConfig(live);
assert.ok(thirteen.ok);
if (thirteen.ok) {
  assert.equal(thirteen.config.plans.length, 39);
  assert.deepEqual(thirteen.config.plans.filter((p) => p.track === 'driving').map((p) => [p.id, p.labelAr, p.priceEgp, p.trial ?? null]),
    [['sanad_drv_30d', 'سند سواقة وتوصيل – 30 يوم', 900, null], ['sanad_drv_30d_returning', 'سند سواقة وتوصيل – تجديد أو عميل سابق', 750, null],
      ['sanad_drv_7d', 'سند سواقة وتوصيل – أسبوع تجربة', 250, { jobs: 7, maxExtensions: 1 }]]);
  for (const track of SANAD_TRACK_IDS) assert.deepEqual(offerTerms(thirteen.config, track), offerTerms(thirteen.config, 'sales'), track);
  assert.equal(offerTerms(thirteen.config, null)?.trial.priceEgp, 250, 'one offer for everybody, before the field is known');
  assert.equal((priceTextAr(thirteen.config, null) ?? '').split('كل التخصصات').length, 4, 'three lines, no list of names');
  // Saving the page as it was loaded is accepted, and stored plans then stand alone.
  const saved = parseSanadPlansConfig(thirteen.config, { inherit: false });
  assert.ok(saved.ok && saved.config.plans.length === 39);
  const noTrial = structuredClone(thirteen.config); noTrial.plans = noTrial.plans.filter((p) => p.id !== 'sanad_drv_7d');
  const kept = parseSanadPlansConfig(noTrial); assert.ok(kept.ok && !kept.config.plans.some((p) => p.id === 'sanad_drv_7d'), 'a track with plans of its own inherits nothing');
}
// A save writes exactly what was submitted (no inheritance) …
const raw4 = parseSanadPlansConfig(prodLike, { inherit: false });
assert.ok(raw4.ok && raw4.config.plans.length === prodLike.plans.length, 'inherit:false keeps the stored plans only');
// … and accounting switched off (priced) switches the inherited plans off too, at its price.
const accOff = structuredClone(prodLike) as unknown as { plans: { track: string; active: boolean }[] };
accOff.plans.filter((p) => p.track === 'accounting').forEach((p) => { p.active = false; });
const accOffParsed = parseSanadPlansConfig(accOff);
assert.ok(accOffParsed.ok);
if (accOffParsed.ok) assert.deepEqual(accOffParsed.config.plans.filter((p) => p.track === 'sales').map((p) => [p.priceEgp, p.active]), [[990, false], [750, false]]);
assert.equal(guaranteeTypeFor('engineering'), 'email_sends');
for (const track of SANAD_TRACK_IDS) if (track !== 'engineering') assert.equal(guaranteeTypeFor(track), 'kits_or_sends', track);
console.log('✓ tracks: old plans config parses; new tracks default to seats 20 / target 30 at the accounting price');

// ── Tanqeeb: the core wave reads only engineering + accounting pages; the second wave the rest ──
const core = tanqeebListingUrls('core'), more = tanqeebListingUrls('more');
assert.ok(core.length > 0 && more.length > 0);
assert.equal(new Set([...core, ...more]).size, core.length + more.length, 'waves do not overlap');
assert.deepEqual(tanqeebListingUrls(), core, 'default wave is core');
const enUrl = (id: string) => new URL(`/s/jobs/${(TANQEEB_ROLE_SLUGS as Record<string, { en: string }>)[id].en}`, 'https://egypt.tanqeeb.com').href;
for (const id of SANAD_ROLE_IDS.filter((id) => id in TANQEEB_ROLE_SLUGS)) {
  const isCore = ['engineering', 'accounting'].includes(SANAD_ROLES[id].track);
  assert.ok((isCore ? core : more).includes(enUrl(id)), `${id} listing in its wave`);
}
// A wave longer than one run's page budget rotates by WORKING day (the cron skips Fri/Sat): two consecutive runs —
// Thursday Dec 17 and Sunday Dec 20 — read every page; Friday would repeat Thursday's pages (no run that day).
const day = Date.UTC(2026, 11, 17, 5, 30), sunday = day + 3 * 86_400_000;
assert.ok(more.length > 40 && more.length <= 80, `more wave has ${more.length} pages`);
const twoDays = new Set([...dailyListingSlice(more, 40, day), ...dailyListingSlice(more, 40, sunday)]);
assert.deepEqual(dailyListingSlice(more, 40, day + 86_400_000), dailyListingSlice(more, 40, day), 'Friday shares Thursday');
assert.equal(workingDayIndex(sunday), workingDayIndex(day) + 1, 'Sunday follows Thursday');
// A small page budget still reaches every page within a cycle of runs (no weekday is stuck on the same slice).
const seen = new Set<string>(); for (let d = 0; d < 14; d++) dailyListingSlice(more, 10, day + d * 86_400_000).forEach(u => seen.add(u));
assert.equal(seen.size, more.length, '10 pages a run cover the wave within two weeks');
assert.equal(twoDays.size, more.length, 'two consecutive days cover the whole second wave');
assert.equal(dailyListingSlice(more, 40, day).length, 40);
assert.deepEqual(dailyListingSlice(core, 40, day), core.slice(0, 40), 'a wave that fits is read whole, in order');
assert.deepEqual(dailyListingSlice(more, 40, day), dailyListingSlice(more, 40, day + 3_600_000), 'same UTC day, same pages');
console.log('✓ tracks: Tanqeeb waves split core and new-track pages; the long wave rotates daily');

// ── Allocation: 250 fresher sales vacancies cannot push the only engineering one out of the 200 slots ──
type Fair = { id: string; job: { track: import('../sanad/tracks').SanadTrack | null } };
const busy: Fair[] = [...Array.from({ length: 250 }, (_, i) => ({ id: `s${i}`, job: { track: 'sales' as const } })),
  { id: 'e0', job: { track: 'engineering' } }, { id: 'n0', job: { track: null } }];
const fair = fairShareByTrack(busy, 200);
assert.equal(fair.length, 200);
assert.ok(fair.some(f => f.id === 'e0') && fair.some(f => f.id === 'n0'), 'every track keeps a slot');
assert.deepEqual(fair.filter(f => f.job.track === 'sales').map(f => f.id), busy.slice(0, 198).map(f => f.id), 'each track keeps its own order');
assert.deepEqual(fair.map(f => f.id), busy.filter(f => fair.includes(f)).map(f => f.id), 'the result keeps the input order');
assert.deepEqual(fairShareByTrack(busy.slice(0, 5), 200), busy.slice(0, 5), 'under the cap nothing changes');
console.log('✓ tracks: allocation shares its vacancy cap across tracks');
