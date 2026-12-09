/**
 * Canonical roles and cities — the ONLY vocabulary a job-search request may be built from
 * (PLAN.md v1.4 S10: search requests carry no personal data). A customer's CV is mapped to these
 * ids; the ids, never the customer's words, become provider parameters.
 *
 * Also classifies a job title into a role (discipline) and a seniority band (B4, review V6).
 */
import { normalizeText } from '@/lib/funnel/arabic';

export type SanadTrack = 'accounting' | 'engineering';

export const SANAD_ROLE_IDS = [
  'acc_general', 'acc_cost', 'acc_audit',
  'acc_tax', 'acc_ap_ar', 'acc_treasury', 'acc_payroll', 'acc_inventory', 'acc_financial_analyst', 'acc_chief',
  'eng_civil', 'eng_architect', 'eng_mechanical', 'eng_electrical', 'eng_site', 'eng_technical_office', 'eng_sales',
  'eng_mep', 'eng_planning', 'eng_qs', 'eng_qaqc', 'eng_hse', 'eng_maintenance', 'eng_production', 'eng_project',
] as const;
export type SanadRoleId = (typeof SANAD_ROLE_IDS)[number];

/** Bounded free board searches, accounting first; broad roles cover their related specialties. */
const BOARD_ROLE_IDS = ['acc_general', 'acc_cost', 'acc_audit', 'acc_tax', 'acc_financial_analyst', 'acc_chief',
  'eng_civil', 'eng_architect', 'eng_mechanical', 'eng_electrical', 'eng_technical_office', 'eng_sales'] as const satisfies readonly SanadRoleId[];

export interface SanadRole {
  id: SanadRoleId;
  track: SanadTrack;
  /** English job title used in a search query. */
  queryEn: string;
  /** Title phrases (normalizeText form) that identify the role. */
  aliases: string[];
}

export const SANAD_ROLES: Record<SanadRoleId, SanadRole> = {
  acc_general: { id: 'acc_general', track: 'accounting', queryEn: 'accountant',
    aliases: ['accountant', 'general accountant', 'senior accountant', 'financial accountant', 'gl accountant', 'accounting specialist', 'accounting supervisor', 'accounting team lead', 'accounting leader', 'finance graduate', 'محاسب', 'محاسبه', 'محاسب عام', 'محاسبين', 'مشرف حسابات'] },
  acc_cost: { id: 'acc_cost', track: 'accounting', queryEn: 'cost accountant',
    aliases: ['cost accountant', 'costing accountant', 'cost control accountant', 'cost accounting', 'cost accounting manager', 'محاسب تكاليف', 'تكاليف'] },
  acc_audit: { id: 'acc_audit', track: 'accounting', queryEn: 'auditor',
    aliases: ['auditor', 'internal auditor', 'external auditor', 'internal audit', 'external audit', 'audit senior', 'audit associate', 'audit manager', 'audit director', 'مراجع حسابات', 'مراجع داخلي', 'مدقق حسابات', 'مراجع', 'مدقق'] },
  acc_tax: { id: 'acc_tax', track: 'accounting', queryEn: 'tax accountant',
    aliases: ['tax accountant', 'tax specialist', 'tax intern', 'محاسب ضرائب', 'ضرائب'] },
  acc_ap_ar: { id: 'acc_ap_ar', track: 'accounting', queryEn: 'accounts payable accountant',
    aliases: ['accounts payable', 'accounts receivable', 'ap ar accountant', 'ap accountant', 'ar accountant', 'credit accountant', 'collection accountant', 'محاسب موردين', 'محاسب عملاء', 'حسابات دائنة', 'حسابات مدينة', 'حسابات دائنة مدينة'] },
  acc_treasury: { id: 'acc_treasury', track: 'accounting', queryEn: 'treasury accountant',
    aliases: ['treasury accountant', 'treasury specialist', 'cash management', 'محاسب خزينة', 'خزينة'] },
  acc_payroll: { id: 'acc_payroll', track: 'accounting', queryEn: 'payroll accountant',
    aliases: ['payroll accountant', 'payroll specialist', 'محاسب مرتبات', 'محاسب أجور', 'مرتبات'] },
  acc_inventory: { id: 'acc_inventory', track: 'accounting', queryEn: 'inventory accountant',
    aliases: ['inventory accountant', 'stock accountant', 'warehouse accountant', 'محاسب مخازن', 'محاسب مخزون'] },
  acc_financial_analyst: { id: 'acc_financial_analyst', track: 'accounting', queryEn: 'financial analyst',
    aliases: ['financial analyst', 'fp&a', 'budgeting analyst', 'محلل مالي'] },
  acc_chief: { id: 'acc_chief', track: 'accounting', queryEn: 'chief accountant',
    aliases: ['chief accountant', 'finance manager', 'financial manager', 'financial controller', 'accounting manager', 'chief accounting officer', 'cfo', 'رئيس حسابات', 'مدير حسابات', 'مدير مالي', 'مراقب مالي'] },
  eng_civil: { id: 'eng_civil', track: 'engineering', queryEn: 'civil engineer',
    aliases: ['civil engineer', 'structural engineer', 'civil site engineer', 'civil', 'مهندس مدني', 'مهندس انشائي', 'مدني'] },
  eng_architect: { id: 'eng_architect', track: 'engineering', queryEn: 'architect',
    aliases: ['architect', 'architectural engineer', 'interior architect', 'مهندس معماري', 'معماري'] },
  eng_mechanical: { id: 'eng_mechanical', track: 'engineering', queryEn: 'mechanical engineer',
    aliases: ['mechanical engineer', 'mechanical site engineer', 'hvac engineer', 'mechanical', 'مهندس ميكانيكا', 'مهندس ميكانيكي', 'ميكانيكا'] },
  eng_electrical: { id: 'eng_electrical', track: 'engineering', queryEn: 'electrical engineer',
    aliases: ['electrical engineer', 'electrical site engineer', 'elec eng', 'elv systems engineer', 'low current engineer', 'electrical', 'مهندس كهرباء', 'مهندس كهربا', 'كهرباء'] },
  eng_site: { id: 'eng_site', track: 'engineering', queryEn: 'site engineer',
    aliases: ['site engineer', 'construction engineer', 'execution engineer', 'مهندس موقع', 'مهندس تنفيذ', 'مهندس تنفيذي'] },
  eng_technical_office: { id: 'eng_technical_office', track: 'engineering', queryEn: 'technical office engineer',
    aliases: ['technical office engineer', 'technical office', 'tender engineer', 'tendering engineer', 'مكتب فني', 'مهندس مكتب فني',
      'مهندس مناقصات', 'مناقصات'] },
  eng_sales: { id: 'eng_sales', track: 'engineering', queryEn: 'sales engineer',
    aliases: ['sales engineer', 'sales engineers', 'technical sales engineer', 'presales engineer', 'pre sales engineer',
      'business development engineer', 'مهندس مبيعات', 'مهندس مبيعات فني'] },
  eng_mep: { id: 'eng_mep', track: 'engineering', queryEn: 'MEP engineer',
    aliases: ['mep engineer', 'mep design', 'plumbing engineer', 'مهندس mep', 'مهندس صحي', 'mep'] },
  eng_planning: { id: 'eng_planning', track: 'engineering', queryEn: 'planning engineer',
    aliases: ['planning engineer', 'planning cost control', 'planning and cost control', 'cost control engineer', 'project control', 'project controls', 'مهندس تخطيط', 'مهندس تخطيط ومتابعة'] },
  eng_qs: { id: 'eng_qs', track: 'engineering', queryEn: 'quantity surveyor',
    aliases: ['quantity surveyor', 'qs engineer', 'quantity surveying', 'حصر كميات', 'مهندس حصر'] },
  eng_qaqc: { id: 'eng_qaqc', track: 'engineering', queryEn: 'quality control engineer',
    aliases: ['qa qc engineer', 'qa engineer', 'qc engineer', 'quality control engineer', 'quality assurance engineer', 'quality engineer', 'مهندس جودة', 'مهندس مراقبة جودة'] },
  eng_hse: { id: 'eng_hse', track: 'engineering', queryEn: 'HSE engineer',
    aliases: ['hse engineer', 'safety engineer', 'health and safety engineer', 'مهندس سلامة', 'سلامة وصحة مهنية'] },
  eng_maintenance: { id: 'eng_maintenance', track: 'engineering', queryEn: 'maintenance engineer',
    aliases: ['maintenance engineer', 'facility maintenance', 'مهندس صيانة'] },
  eng_production: { id: 'eng_production', track: 'engineering', queryEn: 'production engineer',
    aliases: ['production engineer', 'process engineer', 'industrial engineer', 'manufacturing engineer', 'مهندس إنتاج', 'مهندس صناعي', 'مهندس عمليات'] },
  eng_project: { id: 'eng_project', track: 'engineering', queryEn: 'project engineer',
    aliases: ['project engineer', 'projects engineer', 'مهندس مشروعات', 'مهندس مشروع'] },
};

/** Disciplines beat functions; specific accounting roles beat general accounting. */
const CLASSIFY_ORDER: SanadRoleId[] = [
  // A discipline beats a function: «Senior Electrical Engineer - Technical Office» is electrical.
  'eng_architect', 'eng_mechanical', 'eng_electrical', 'eng_civil',
  'eng_maintenance', 'eng_production', 'eng_qaqc', 'eng_hse', 'eng_planning', 'eng_qs', 'eng_project',
  'eng_sales', 'eng_mep', 'eng_technical_office', 'eng_site',
  'acc_cost', 'acc_audit', 'acc_tax', 'acc_ap_ar', 'acc_treasury', 'acc_payroll', 'acc_inventory',
  'acc_financial_analyst', 'acc_chief', 'acc_general',
];

function words(text: string): string {
  return ` ${normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim()} `;
}

/** The role a job title belongs to, or null when the title isn't one Sanad serves. */
export function classifyRole(title: string | null | undefined): SanadRoleId | null {
  if (!title) return null;
  const t = words(title);
  // «مكتب فني» is an engineering function, not a technician word.
  const nonEngineer = / (?:technicians?|foreman|foremen|operators?|draftsman|draftsmen|draughtsman|draughtsmen|فني|فنيين|فنيون|فورمان|مشغل|مشغلين|رسام|رسامين) /u.test(t.replace(/ مكتب فني /gu, ' '));
  const engineer = / (?:engineers?|eng|architect|مهندس|مهندسه|مهندسين|مهندسون) /u.test(t);
  // Not bare «site»/«موقع»: «Site Accountant - Civil Works» and «محاسب موقع» are accounting titles.
  const engineeringSignal = engineer || / (?:technical office|مكتب فني|tenders?|tendering|مناقصات) /u.test(t);
  for (const id of CLASSIFY_ORDER) {
    if (SANAD_ROLES[id].aliases.some((a) => {
      // Discipline alone does not turn a technician/operator title into an engineer vacancy.
      if (nonEngineer && !engineer && ['mechanical', 'electrical', 'civil', 'mep', 'ميكانيكا', 'كهرباء', 'مدني', 'معماري'].includes(a)) return false;
      if ((a === 'civil' || a === 'mep') && !engineeringSignal) return false;
      return t.includes(` ${words(a).trim()} `);
    })) return id;
  }
  return null;
}

// ── Cities a search may target ───────────────────────────────────────────────

export const SANAD_SEARCH_CITY_IDS = ['greater_cairo', 'alexandria'] as const;
export type SanadSearchCityId = (typeof SANAD_SEARCH_CITY_IDS)[number];
const CITY_QUERY: Record<SanadSearchCityId, string> = { greater_cairo: 'Cairo', alexandria: 'Alexandria' };

export type SanadSearchWindow = 'today' | '3days' | 'week';

export interface JSearchParams {
  query: string;
  country: 'eg';
  date_posted: SanadSearchWindow;
  num_pages: number;
}

/**
 * Builds provider parameters from canonical ids ONLY (S10). Anything outside the vocabulary throws —
 * there is no path for free text, a name or a CV phrase to reach the provider.
 */
export function buildJSearchParams(roleId: string, cityId: string, window: string, pages = 1): JSearchParams {
  if (!(SANAD_ROLE_IDS as readonly string[]).includes(roleId)) throw new Error(`unknown roleId: ${roleId}`);
  if (!(SANAD_SEARCH_CITY_IDS as readonly string[]).includes(cityId)) throw new Error(`unknown cityId: ${cityId}`);
  if (!['today', '3days', 'week'].includes(window)) throw new Error(`unknown window: ${window}`);
  if (!Number.isInteger(pages) || pages < 1 || pages > 3) throw new Error(`pages out of range: ${pages}`);
  const role = SANAD_ROLES[roleId as SanadRoleId];
  return {
    query: `${role.queryEn} jobs in ${CITY_QUERY[cityId as SanadSearchCityId]}`,
    country: 'eg',
    date_posted: window as SanadSearchWindow,
    num_pages: pages,
  };
}

/** JSearch's existing free quota stays on the original ten roles. */
export const JSEARCH_SEED_ROLE_IDS = [
  'acc_general', 'acc_cost', 'acc_audit',
  'eng_civil', 'eng_architect', 'eng_mechanical', 'eng_electrical', 'eng_site', 'eng_technical_office', 'eng_sales',
] as const satisfies readonly SanadRoleId[];

/** Phase B dry-run seed (review V5): original ten roles × 2 metros. */
export const PHASE_B_SEED: readonly { roleId: SanadRoleId; cityId: SanadSearchCityId }[] = JSEARCH_SEED_ROLE_IDS.flatMap(
  (roleId) => SANAD_SEARCH_CITY_IDS.map((cityId) => ({ roleId, cityId })),
);

// ── Seniority (review V6) ────────────────────────────────────────────────────

export type SanadSeniority = 'fresh_grad' | 'junior_1_3' | 'mid_3_5' | 'senior_5_plus' | 'unspecified';

export function seniorityFromYears(minYears: number): SanadSeniority {
  if (minYears < 1) return 'fresh_grad';
  if (minYears < 3) return 'junior_1_3';
  if (minYears < 5) return 'mid_3_5';
  return 'senior_5_plus';
}

// Years count only next to an experience word — «السن لا يزيد عن 25 سنة» (age) and «منذ 20 عاما»
// (company history) are not experience (review G11).
const YEAR_UNIT = '(?:years?|yrs?|سنوات|سنين|سنه|اعوام|عام|عاما)';
const RANGE = '(\\d{1,2})\\s*(?:\\+|(?:-|–|to|الي|او|حتي|ل)\\s*\\d{1,2})?';
const EXP_BEFORE_RE = new RegExp(`(?:خبره|خبرات|experience|exp)[^\\d]{0,25}?${RANGE}\\s*${YEAR_UNIT}`, 'u');
const EXP_AFTER_RE = new RegExp(`${RANGE}\\s*${YEAR_UNIT}\\s*(?:of\\s+)?(?:experience|exp|خبره|من الخبره)`, 'u');
const TWO_YEARS_RE = /(?:خبره|experience)[^\d]{0,15}(?:سنتين|two years)|(?:سنتين|two years) (?:خبره|of experience|experience)/;

/**
 * Seniority from the parser's minYears when known, else from the text: explicit fresh-graduate wording,
 * then experience-anchored years, then plain words. Anything unclear is `unspecified` — never guessed.
 */
export function extractSeniority(text: string | null | undefined, minYears?: number | null): SanadSeniority {
  if (typeof minYears === 'number' && Number.isFinite(minYears) && minYears >= 0) return seniorityFromYears(minYears);
  if (!text) return 'unspecified';
  const t = normalizeText(text);
  if (/fresh grad|fresh graduate|حديث التخرج|حديثي التخرج|حديثي تخرج|no experience|بدون خبره|لا يشترط خبره/.test(t)) return 'fresh_grad';
  if (TWO_YEARS_RE.test(t)) return 'junior_1_3';
  const m = t.match(EXP_BEFORE_RE) ?? t.match(EXP_AFTER_RE);
  if (m) {
    const years = Number(m[1]);
    if (years <= 40) return seniorityFromYears(years);
  }
  if (/\bsenior\b|\bsr\b|سينيور|سنيور/.test(t)) return 'senior_5_plus';
  if (/\bjunior\b|\bjr\b|جونيور/.test(t)) return 'junior_1_3';
  return 'unspecified';
}

/**
 * Seniority words in the TITLE only — part of a vacancy's identity (review G10/P12), so a company's
 * «Junior» and «Senior» openings stay separate while copies of one title on several boards still merge.
 */
export function titleSeniority(title: string | null | undefined): 'senior' | 'junior' | 'any' {
  const t = ` ${normalizeText(title ?? '').replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  if (/ (?:senior|sr|lead|head|manager|supervisor|chief|director|سينيور|سنيور|رئيس|مدير|مشرف) /.test(t)) return 'senior';
  if (/ (?:junior|jr|assistant|trainee|intern|graduate|جونيور|مساعد|متدرب|حديث|حديثي) /.test(t)) return 'junior';
  return 'any';
}

/** Canonical English terms only; no candidate data enters a board request. */
export const BOARD_ROLE_QUERIES: readonly string[] = BOARD_ROLE_IDS.map(id => SANAD_ROLES[id].queryEn);
