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
  'eng_civil', 'eng_architect', 'eng_mechanical', 'eng_electrical', 'eng_site', 'eng_technical_office', 'eng_sales',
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
    aliases: ['accountant', 'general accountant', 'senior accountant', 'financial accountant', 'gl accountant', 'accounting specialist', 'accounting supervisor', 'accounting team lead', 'accounting leader', 'accounting manager', 'chief accounting officer', 'finance manager', 'financial manager', 'finance graduate', 'tax accountant', 'tax specialist', 'tax intern', 'محاسب', 'محاسبه', 'محاسب عام', 'محاسبين', 'محاسب ضرائب', 'مشرف حسابات', 'رئيس حسابات', 'مدير حسابات', 'مدير مالي'] },
  acc_cost: { id: 'acc_cost', track: 'accounting', queryEn: 'cost accountant',
    aliases: ['cost accountant', 'costing accountant', 'cost control accountant', 'cost accounting', 'cost accounting manager', 'محاسب تكاليف', 'تكاليف'] },
  acc_audit: { id: 'acc_audit', track: 'accounting', queryEn: 'auditor',
    aliases: ['auditor', 'internal auditor', 'external auditor', 'internal audit', 'external audit', 'audit senior', 'audit associate', 'audit manager', 'audit director', 'مراجع حسابات', 'مراجع داخلي', 'مدقق حسابات', 'مراجع', 'مدقق'] },
  eng_civil: { id: 'eng_civil', track: 'engineering', queryEn: 'civil engineer',
    aliases: ['civil engineer', 'structural engineer', 'civil site engineer', 'مهندس مدني', 'مهندس انشائي', 'مدني'] },
  eng_architect: { id: 'eng_architect', track: 'engineering', queryEn: 'architect',
    aliases: ['architect', 'architectural engineer', 'interior architect', 'مهندس معماري', 'معماري'] },
  eng_mechanical: { id: 'eng_mechanical', track: 'engineering', queryEn: 'mechanical engineer',
    aliases: ['mechanical engineer', 'mechanical site engineer', 'hvac engineer', 'mep mechanical', 'mep engineer', 'mep design engineer', 'mechanical', 'مهندس ميكانيكا', 'مهندس ميكانيكي', 'ميكانيكا'] },
  eng_electrical: { id: 'eng_electrical', track: 'engineering', queryEn: 'electrical engineer',
    aliases: ['electrical engineer', 'electrical site engineer', 'elec eng', 'elv systems engineer', 'low current engineer', 'electrical', 'مهندس كهرباء', 'مهندس كهربا', 'كهرباء'] },
  eng_site: { id: 'eng_site', track: 'engineering', queryEn: 'site engineer',
    aliases: ['site engineer', 'construction engineer', 'execution engineer', 'مهندس موقع', 'مهندس تنفيذ', 'مهندس تنفيذي'] },
  eng_technical_office: { id: 'eng_technical_office', track: 'engineering', queryEn: 'technical office engineer',
    aliases: ['technical office engineer', 'technical office', 'tender engineer', 'tendering engineer', 'quantity surveyor',
      'quantity surveying engineer', 'quantity surveying', 'qs engineer', 'planning engineer', 'مكتب فني', 'مهندس مكتب فني',
      'مهندس مناقصات', 'مناقصات', 'حصر كميات', 'مهندس حصر كميات', 'مهندس تخطيط'] },
  eng_sales: { id: 'eng_sales', track: 'engineering', queryEn: 'sales engineer',
    aliases: ['sales engineer', 'sales engineers', 'technical sales engineer', 'presales engineer', 'pre sales engineer',
      'business development engineer', 'مهندس مبيعات', 'مهندس مبيعات فني'] },
};

/** Most specific first: «Mechanical Site Engineer» is mechanical; «Electrical Sales Engineer» is sales. */
const CLASSIFY_ORDER: SanadRoleId[] = [
  // A discipline beats a function: «Senior Electrical Engineer - Technical Office» is electrical.
  'eng_sales', 'acc_cost', 'acc_audit', 'eng_architect', 'eng_mechanical', 'eng_electrical', 'eng_civil', 'eng_technical_office', 'eng_site', 'acc_general',
];

function words(text: string): string {
  return ` ${normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim()} `;
}

/** The role a job title belongs to, or null when the title isn't one Sanad serves. */
export function classifyRole(title: string | null | undefined): SanadRoleId | null {
  if (!title) return null;
  const t = words(title);
  for (const id of CLASSIFY_ORDER) {
    if (SANAD_ROLES[id].aliases.some((a) => t.includes(` ${words(a).trim()} `))) return id;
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

/** Phase B dry-run seed (review V5): every canonical role × 2 metros. */
export const PHASE_B_SEED: readonly { roleId: SanadRoleId; cityId: SanadSearchCityId }[] = SANAD_ROLE_IDS.flatMap(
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

const YEARS_RE = /(\d{1,2})\s*(?:\+|(?:-|–|to|الي|او|حتي|ل)\s*\d{1,2})?\s*(?:years?|yrs?|سنوات|سنين|سنه|اعوام|عام)(?![\p{L}])/u;

/**
 * Seniority from the parser's minYears when known, else from the text: years patterns first, then
 * plain words. Anything unclear is `unspecified` — never guessed.
 */
export function extractSeniority(text: string | null | undefined, minYears?: number | null): SanadSeniority {
  if (typeof minYears === 'number' && Number.isFinite(minYears) && minYears >= 0) return seniorityFromYears(minYears);
  if (!text) return 'unspecified';
  const t = normalizeText(text);
  if (/سنتين|two years/.test(t)) return 'junior_1_3';
  const m = t.match(YEARS_RE);
  if (m) return seniorityFromYears(Number(m[1]));
  if (/fresh grad|fresh graduate|حديث التخرج|حديثي التخرج|حديثي تخرج|no experience|بدون خبره|لا يشترط خبره/.test(t)) return 'fresh_grad';
  if (/\bsenior\b|\bsr\b|سينيور|سنيور/.test(t)) return 'senior_5_plus';
  if (/\bjunior\b|\bjr\b|جونيور/.test(t)) return 'junior_1_3';
  return 'unspecified';
}
