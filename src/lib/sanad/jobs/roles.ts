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
  'eng_agri', 'eng_telecom', 'eng_interior', 'eng_automation', 'eng_industrial',
] as const;
export type SanadRoleId = (typeof SANAD_ROLE_IDS)[number];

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
    aliases: ['production engineer', 'process engineer', 'manufacturing engineer', 'مهندس إنتاج', 'مهندس عمليات'] },
  eng_project: { id: 'eng_project', track: 'engineering', queryEn: 'project engineer',
    aliases: ['project engineer', 'projects engineer', 'مهندس مشروعات', 'مهندس مشروع'] },
  eng_agri: { id: 'eng_agri', track: 'engineering', queryEn: 'agricultural engineer',
    aliases: ['agricultural engineer', 'agriculture engineer', 'agronomist', 'agronomy', 'horticulture',
      'landscape engineer', 'farm engineer', 'agriculture quality manager', 'agricultural', 'agriculture', 'landscape',
      'مهندس زراعي', 'هندسه زراعيه', 'مهندس زراعه', 'مهندس لاندسكيب', 'مهندس بساتين'] },
  eng_telecom: { id: 'eng_telecom', track: 'engineering', queryEn: 'telecommunications engineer',
    aliases: ['telecom engineer', 'telecommunications engineer', 'communications engineer', 'electronics engineer',
      'rf engineer', 'drive test engineer', 'transmission engineer', 'core network engineer', 'network engineer',
      'telecom', 'telecommunications', 'communications', 'electronics', 'rf', 'drive test', 'transmission',
      'core network', 'network', 'cs core', 'ims', 'svc',
      'مهندس اتصالات', 'مهندس الكترونيات', 'اتصالات والكترونيات', 'اتصالات', 'الكترونيات'] },
  eng_interior: { id: 'eng_interior', track: 'engineering', queryEn: 'interior design engineer',
    aliases: ['interior design engineer', 'interior designer', 'fit out engineer', 'finishing engineer',
      'interior design', 'fit out', 'finishing', 'مهندس ديكور', 'مهندس تشطيبات', 'تصميم داخلي', 'ديكور', 'تشطيبات'] },
  eng_automation: { id: 'eng_automation', track: 'engineering', queryEn: 'automation engineer',
    aliases: ['automation engineer', 'mechatronics engineer', 'instrumentation engineer', 'control systems engineer', 'control engineer',
      'plc engineer', 'scada engineer', 'i&c engineer', 'automation', 'mechatronics', 'instrumentation',
      'plc', 'scada', 'i&c', 'مهندس ميكاترونكس', 'مهندس تحكم', 'مهندس اجهزه دقيقه', 'ميكاترونكس', 'تحكم', 'اجهزه دقيقه'] },
  eng_industrial: { id: 'eng_industrial', track: 'engineering', queryEn: 'industrial engineer',
    aliases: ['industrial engineer', 'lean engineer', 'lean manufacturing engineer', 'continuous improvement engineer',
      'process improvement engineer', 'industrial', 'lean', 'lean manufacturing', 'continuous improvement', 'process improvement',
      'مهندس صناعي', 'هندسه صناعيه', 'صناعي'] },
};

/** Disciplines beat functions; specific accounting roles beat general accounting. */
const CLASSIFY_ORDER: SanadRoleId[] = [
  // A discipline beats a function: «Senior Electrical Engineer - Technical Office» is electrical.
  'eng_architect', 'eng_mechanical', 'eng_electrical', 'eng_civil',
  'eng_agri', 'eng_telecom', 'eng_interior', 'eng_automation', 'eng_industrial',
  'eng_maintenance', 'eng_production', 'eng_qaqc', 'eng_hse', 'eng_planning', 'eng_qs', 'eng_project',
  'eng_sales', 'eng_mep', 'eng_technical_office', 'eng_site',
  'acc_cost', 'acc_audit', 'acc_tax', 'acc_ap_ar', 'acc_treasury', 'acc_payroll', 'acc_inventory',
  'acc_financial_analyst', 'acc_chief', 'acc_general',
];

// Bare discipline words need an engineering signal; occupational phrases (e.g. agronomist,
// interior designer, agriculture quality manager) identify a served specialty on their own.
const GATED_ENGINEERING_ALIASES = new Set([
  'civil', 'mep', 'agronomy', 'horticulture', 'agricultural', 'agriculture', 'landscape',
  'telecom', 'telecommunications', 'communications', 'electronics', 'rf', 'drive test', 'transmission',
  'core network', 'network', 'cs core', 'ims', 'svc', 'اتصالات', 'الكترونيات',
  'interior design', 'fit out', 'finishing', 'ديكور', 'تشطيبات',
  'automation', 'mechatronics', 'instrumentation', 'plc', 'scada', 'i&c',
  'ميكاترونكس', 'تحكم', 'اجهزه دقيقه',
  'industrial', 'lean', 'lean manufacturing', 'continuous improvement', 'process improvement', 'صناعي',
]);
const NEW_SPECIALTY_IDS: readonly SanadRoleId[] = ['eng_agri', 'eng_telecom', 'eng_interior', 'eng_automation', 'eng_industrial'];

function words(text: string): string {
  return ` ${normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim()} `;
}

// Words that may stand before «control engineer» in an automation title; anything else («pest», «access», «credit»,
// «production», «material») names a different trade (review round 2, S2#8).
const CONTROL_QUALIFIERS = new Set(['senior', 'sr', 'junior', 'jr', 'lead', 'chief', 'principal', 'head', 'assistant',
  'process', 'industrial', 'instrumentation', 'automation', 'motion', 'electrical', 'plant', 'dcs', 'plc', 'scada', 'c']);
function industrialControl(t: string): boolean {
  const tokens = t.trim().split(' ');
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i] !== 'control') continue;
    let j = i - 1;
    while (j >= 0 && tokens[j] === 'and') j--;
    if (j < 0 || CONTROL_QUALIFIERS.has(tokens[j])) continue;
    return false;
  }
  return true;
}

// Final test, Dec 16: «Telecom Site Engineer» builds telecom sites, not buildings, and reached a civil engineer as
// «نفس تخصصك». Unambiguous telecom words beat the generic site/project function. Not «network» or «transmission»
// (water networks and power lines are civil/electrical), and not a real function («HSE Engineer - Telecom Projects»).
const TELECOM_SITE_WORDS = / (?:telecom|telecoms|telecommunication|telecommunications|rf|bts|ftth|fiber optics?|fibre optics?|optical fiber|اتصالات) /u;

/** The role a job title belongs to, or null when the title isn't one Sanad serves. */
export function classifyRole(title: string | null | undefined): SanadRoleId | null {
  if (!title) return null;
  const t = words(title);
  // «مكتب فني» is an engineering function, not a technician word.
  const nonEngineer = / (?:technicians?|foreman|foremen|operators?|draftsman|draftsmen|draughtsman|draughtsmen|فني|فنيين|فنيون|فورمان|مشغل|مشغلين|رسام|رسامين) /u.test(t.replace(/ مكتب فني /gu, ' '));
  const itArchitect = / (?:software|solution|solutions|cloud|data|enterprise|it|system|systems|security|network|technical(?! office)|application|integration|infrastructure|devops|salesforce|aws|azure|java|net|sap|erp|crm|platform|backend|frontend|ai|ml) /u.test(t)
    && !/ (?:architectural|building|buildings|landscape|interior|urban|revit|autocad|design studio|معماري) /u.test(t);
  const engineer = / (?:engineers?|eng|مهندس|مهندسه|مهندسين|مهندسون) /u.test(t)
    || (!itArchitect && t.includes(' architect '));
  // Not bare «site»/«موقع»: «Site Accountant - Civil Works» and «محاسب موقع» are accounting titles.
  const engineeringSignal = engineer || / (?:technical office|مكتب فني|tenders?|tendering|مناقصات) /u.test(t);
  const matches = (id: SanadRoleId, sectorWords: boolean) => SANAD_ROLES[id].aliases.some((a) => {
    if (id === 'eng_architect' && a === 'architect' && itArchitect) return false;
    // Discipline alone does not turn a technician/operator title into an engineer vacancy.
    if (nonEngineer && !engineer && ['mechanical', 'electrical', 'civil', 'mep', 'ميكانيكا', 'كهرباء', 'مدني', 'معماري'].includes(a)) return false;
    // A new specialty's bare sector word («Finishing», «Telecom», «Automation») only decides when no function
    // matched: «Site Engineer - Finishing» stays site, «QC Engineer - Telecom» stays QA/QC.
    if (NEW_SPECIALTY_IDS.includes(id) && GATED_ENGINEERING_ALIASES.has(a) !== sectorWords) return false;
    // «Quality/Document/Cost/Project Control Engineer» are QA/QC, document control and planning titles.
    if (a === 'control engineer' && / (?:quality|qa|qc|document|documents|cost|project|projects|budget|inventory|stock) control /u.test(t)) return false;
    // S2#8: «Pest/Access/Credit Control Engineer» are not automation. A word qualifying «control» must be industrial
    // (or a seniority word), so only industrial-control titles keep the ambiguous control aliases.
    if ((a === 'control engineer' || a === 'control systems engineer') && !industrialControl(t)) return false;
    if (id === 'eng_automation' && ['automation engineer', 'automation'].includes(a)
      && / (?:software|test|testing|qa|selenium|rpa|devops|web|marketing|sales|process automation) /u.test(t)
      && !/ (?:plc|scada|dcs|industrial|instrumentation|i c|control systems) /u.test(t)) return false;
    if (GATED_ENGINEERING_ALIASES.has(a) && !engineeringSignal) return false;
    return t.includes(` ${words(a).trim()} `);
  });
  for (const id of CLASSIFY_ORDER) {
    if (nonEngineer && !engineer && NEW_SPECIALTY_IDS.includes(id)) continue;
    if (matches(id, false)) return (id === 'eng_site' || id === 'eng_project') && TELECOM_SITE_WORDS.test(t) ? 'eng_telecom' : id;
  }
  if (nonEngineer && !engineer) return null;
  for (const id of NEW_SPECIALTY_IDS) if (matches(id, true)) return id;
  return null;
}

// Telegram titles join a post's first lines («Hiring Now – Telecom Site Engineer — 📍 Location: Cairo — Requirements:»).
const HIRING_PREFIX_SEPARATED = /^(?:we\s*['’]?\s*(?:are|re)\s+hiring|now\s+hiring|hiring\s+now|urgent(?:ly)?\s+hiring|hiring|job\s+(?:opening|vacancy)|vacancy)\s*[:\-–—|!]+\s*/iu;
const HIRING_PREFIX_BARE = /^(?:we\s*['’]?\s*(?:are|re)\s+hiring|now\s+hiring|hiring\s+now)\s+/iu;
/** The title a customer sees: the joined line that names a served role, without a hiring prefix (final test, Dec 16).
 * Display only; stored titles, role classification and dedup keys keep the raw title. */
export function displayJobTitle(title: string): string {
  const parts = title.split(' — ').map(p => p.trim().replace(HIRING_PREFIX_SEPARATED, '').replace(HIRING_PREFIX_BARE, '').trim()).filter(Boolean);
  if (!parts.length) return title.trim();
  return parts.find(p => classifyRole(p) !== null) ?? parts[0];
}

/**
 * The title names this role (one of its aliases appears) yet the current classifier does not choose it: a veto such as
 * an IT «Software Architect», not an unreadable title (review S2#7).
 */
export function classifierRejects(title: string, id: SanadRoleId): boolean {
  const t = words(title);
  return SANAD_ROLES[id].aliases.some(a => t.includes(` ${words(a).trim()} `)) && classifyRole(title) !== id;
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

/** Bounded JSearch quota: original ten roles plus all five Phase M specialties. */
export const JSEARCH_SEED_ROLE_IDS = [
  'acc_general', 'acc_cost', 'acc_audit',
  'eng_civil', 'eng_architect', 'eng_mechanical', 'eng_electrical', 'eng_site', 'eng_technical_office', 'eng_sales',
  'eng_agri', 'eng_telecom', 'eng_interior', 'eng_automation', 'eng_industrial',
] as const satisfies readonly SanadRoleId[];

/** Phase B dry-run seed (review V5, extended in Phase M): fifteen roles × 2 metros. */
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
