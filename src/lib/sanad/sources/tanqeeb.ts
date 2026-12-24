import type { RawPosting } from './types';
import { SANAD_ROLES, type SanadRoleId } from '../jobs/roles';
import { MAX_POST_CHARS } from '../jobs/parse';
import { isValidApplyUrl } from '../jobs/checks';
import { parseRelativeAge } from '../jobs/dates';
import { resolvePlace } from '../jobs/places';
import { htmlToText } from './telegram';
import { businessStartOfDayMsForYmd, businessWeekday, businessYmd } from '@/lib/tz';

export const TANQEEB_ORIGIN = 'https://egypt.tanqeeb.com';

/** Deliberately narrower than robots.txt: no query, credentials, fragment or off-origin redirect. */
export function isAllowedTanqeebUrl(value: string): boolean {
  try {
    const u = new URL(value);
    if (u.origin !== TANQEEB_ORIGIN || u.protocol !== 'https:' || u.username || u.password
      || value.includes('?') || value.includes('#')) return false;
    const path = decodeURIComponent(u.pathname);
    // The detail route can contain several location segments. Never allow robots exclusions there.
    if (/\/local-ad(?:\/|$)/.test(path) || /\/users\/profile_completion_flash_message/.test(path)) return false;
    return /^\/(?:s\/jobs|ar\/s\/وظائف)\/[\p{L}\p{N}_-]+\/?$/u.test(path)
      || /^\/(?:ar\/)?jobs-in-[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*\/jobs\/\d+\.html$/u.test(path);
  } catch { return false; }
}

/** Exact case-sensitive slugs from the downloaded Dec 2026 positions-en/ar sitemaps.
 * Shared broad searches cover specialties absent from the sitemap; Arabic accounting goes first.
 */
export const TANQEEB_ROLE_SLUGS = {
  acc_general: { en: 'accountant', ar: 'محاسبين' },
  acc_cost: { en: 'Cost-Accounting-Manager-Jobs', ar: 'محاسب-تكاليف' },
  acc_audit: { en: 'Auditing-jobs', ar: 'وظائف-مراجع-حسابات' },
  acc_tax: { en: 'accountant', ar: 'محاسب-عام' },
  acc_ap_ar: { en: 'accountant', ar: 'محاسبين' },
  acc_treasury: { en: 'accountant', ar: 'محاسبين' },
  acc_payroll: { en: 'accountant', ar: 'محاسبين' },
  acc_inventory: { en: 'accountant', ar: 'محاسبين' },
  acc_financial_analyst: { en: 'Financial-Analyst', ar: 'محاسب-مالي' },
  acc_chief: { en: 'chief-accountant-jobs', ar: 'وظائف-رئيس-الحسابات' },
  eng_civil: { en: 'civil-engineer', ar: 'مهندس-مدني' },
  eng_architect: { en: 'architect-jobs', ar: 'مهندس-معماري' },
  eng_mechanical: { en: 'Mechanical-Engineer-jobs', ar: 'وظائف-مهندسين-ميكانيكا' },
  eng_electrical: { en: 'Electrical-Engineers', ar: 'مطلوب-مهندسين-كهرباء' },
  eng_site: { en: 'engineer', ar: 'مهندسين' },
  eng_technical_office: { en: 'engineer', ar: 'مهندسين' },
  eng_sales: { en: 'sales-engineer-jobs', ar: 'مهندس-مهندس-مبيعات' },
  eng_mep: { en: 'engineer', ar: 'مهندسين' },
  eng_planning: { en: 'Planning-Engineer-jobs', ar: 'وظائف-مهندس-تخطيط' },
  eng_qs: { en: 'Quantity-surveyor-jobs' },
  eng_qaqc: { en: 'quality-control' },
  eng_hse: { en: 'HSE-Engineer-jobs', ar: 'وظائف-مهندسين-صحة-وسلامة-مهنية' },
  eng_maintenance: { en: 'Maintenance-Engineer-Jobs', ar: 'وظائف-مهندس-صيانة' },
  eng_production: { en: 'Production-Engineer', ar: 'وظائف-مهندس-ميكانيكا-انتاج' },
  eng_project: { en: 'Project-Engineer-jobs', ar: 'وظائف-مهندس-مشروعات' },
  // Use the verified broad pages until specialty-specific sitemap slugs are available.
  eng_agri: { en: 'engineer', ar: 'مهندسين' },
  eng_telecom: { en: 'engineer', ar: 'مهندسين' },
  eng_interior: { en: 'engineer', ar: 'مهندسين' },
  eng_automation: { en: 'engineer', ar: 'مهندسين' },
  eng_industrial: { en: 'engineer', ar: 'مهندسين' },
  // Dec 17, 2026 tracks: slugs paired by position from the Dec 17 positions-en/ar sitemaps.
  sales_rep: { en: 'sales', ar: 'مندوبين-مبيعات' },
  sales_real_estate: { en: 'Real-Estate-Sales-Jobs', ar: 'وظائف-تسويق-عقارى' },
  sales_medical_rep: { en: 'Medical-representative-jobs', ar: 'وظائف-مندوبين-دعاية-طبية' },
  sales_key_account: { en: 'Sales-jobs', ar: 'وظائف-مبيعات' },
  sales_retail: { en: 'Retail-jobs', ar: 'وظائف-الببع-بالتجزئة' },
  sales_coordinator: { en: 'Sales-Coordinator-jobs', ar: 'وظائف-منسق-مبيعات' },
  sales_manager: { en: 'Sales-manager-jobs', ar: 'وظائف-مدير-مبيعات' },
  cs_agent: { en: 'customer-service', ar: 'خدمة-عملاء' },
  cs_telesales: { en: 'Telesales', ar: 'تلى-سيلز' },
  cs_multilingual: { en: 'Call-Center-Jobs', ar: 'وظائف-كول-سنتر' },
  cs_technical_support: { en: 'Technical-Support', ar: 'دعم-فنى' },
  cs_team_leader: { en: 'Call-Center-Jobs', ar: 'وظائف-كول-سنتر' },
  tech_software: { en: 'Programming-jobs', ar: 'وظائف-مبرمجين' },
  tech_backend: { en: 'Java-Developer-jobs', ar: 'وظائف-مبرمجين-جافا' },
  tech_frontend: { en: 'Programming-jobs', ar: 'وظائف-مبرمجين' },
  tech_mobile: { en: 'Android-developers-jobs', ar: 'وظائف-مبرمج-اندرويد' },
  tech_qa: { en: 'Software-Tester-jobs', ar: 'وظائف-اختبار-البرمجيات' },
  tech_devops: { en: 'devops-engineer-jobs', ar: 'وظائف-مهندس-ديف-أوبس' },
  tech_data: { en: 'data-analyst-jobs', ar: 'وظائف-محلل-بيانات' },
  tech_ai: { en: 'Programming-jobs', ar: 'وظائف-مبرمجين' },
  tech_support: { en: 'IT-jobs', ar: 'وظائف-IT' },
  tech_security: { en: 'IT-jobs', ar: 'وظائف-IT' },
  tech_erp: { en: 'Odoo-developer-jobs', ar: 'Odoo-مطور' },
  tech_uiux: { en: 'ui-ux-designer-jobs', ar: 'وظائف-ui-ux-designer' },
  tech_pm: { en: 'IT-jobs', ar: 'وظائف-IT' },
  mkt_general: { en: 'marketing-jobs', ar: 'وظائف-تسويق' },
  mkt_digital: { en: 'E-marketing-Jobs', ar: 'وظائف-تسويق-الكترونى' },
  mkt_social: { en: 'E-marketing-Jobs', ar: 'وظائف-تسويق-الكترونى' },
  mkt_content: { en: 'marketing-jobs', ar: 'وظائف-تسويق' },
  mkt_design: { en: 'graphic-designer', ar: 'مصممين' },
  mkt_video: { en: 'Motion-Graphic-jobs', ar: 'وظائف-موشن-جرافيك' },
  hr_specialist: { en: 'Human-resources-jobs', ar: 'وظائف-موارد-بشرية' },
  hr_recruiter: { en: 'recruitment-specialist-jobs', ar: 'وظائف-أخصائي-التوظيف' },
  hr_manager: { en: 'Human-resources-manager-jobs', ar: 'وظائف-مدير-شئون-عاملين' },
  adm_office: { en: 'secretary-jobs', ar: 'مطلوب-سكرتير-أو-سكرتيرة' },
  adm_reception: { en: 'Receptionist-jobs', ar: 'وظائف-موظف-استقبال' },
  adm_data_entry: { en: 'data-entry', ar: 'داتا-انتري' },
  adm_project: { en: 'project-manager-jobs', ar: 'وظائف-مدير-مشروعات' },
  scm_procurement: { en: 'procurement-officer', ar: 'وظائف-مشتريات' },
  scm_supply_chain: { en: 'supply-chain-manager-jobs', ar: 'وظائف-مدير-سلسلة-التوريد' },
  scm_logistics: { en: 'Logistics-manager-jobs', ar: 'وظائف-مدير-الخدمات-اللوجستية' },
  scm_warehouse: { en: 'Store-Keeper-Jobs', ar: 'وظائف-أمين-مخازن' },
} satisfies Partial<Record<SanadRoleId, { en: string; ar?: string }>>;

/** Two daily waves stay inside one run's request budget: «core» = the engineering and accounting
 * pages (unchanged), «more» = the Dec 17, 2026 tracks, read by a second cron run. */
export type TanqeebWave = 'core' | 'more';
export function tanqeebListingUrls(wave: TanqeebWave = 'core'): string[] {
  const core = (id: string) => ['engineering', 'accounting'].includes(SANAD_ROLES[id as SanadRoleId].track);
  return [...new Set(Object.entries(TANQEEB_ROLE_SLUGS).filter(([id]) => core(id) === (wave === 'core')).flatMap(([, slugs]) => [
    ...('ar' in slugs ? [`${TANQEEB_ORIGIN}/ar/s/وظائف/${slugs.ar}`] : []),
    `${TANQEEB_ORIGIN}/s/jobs/${slugs.en}`,
  ]).map(url => new URL(url).href))];
}

export interface TanqeebCard {
  id: string; url: string; title: string; company: string | null; locationText: string | null;
  country: string | null;
  dateText: string | null; source: string | null; contactEmail: string | null; applyUrl: string | null;
  confidential: boolean; closed: boolean;
}
export interface TanqeebDetail {
  title: string; company: string | null; locationText: string | null; description: string;
  country: string | null;
  closed?: boolean; validThroughMs?: number | null;
  postDateMs: number | null; publisher: string | null; applyUrl: string | null;
}

const clean = (s: string) => htmlToText(s.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
  .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')).trim();
const nullable = (s: string | undefined | null) => s?.trim() || null;
function attrs(tag: string): Record<string, string> {
  return Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
    .map(m => [m[1].toLowerCase(), htmlToText(m[2] ?? m[3])]));
}

/** Match balanced elements so nested divs/spans cannot leak chrome into the description. */
function element(html: string, predicate: (a: Record<string, string>, tag: string) => boolean): string | null {
  const tags = /<([a-z][\w-]*)\b[^>]*>/gi;
  for (const m of html.matchAll(tags)) {
    if (!predicate(attrs(m[0]), m[1].toLowerCase())) continue;
    const rest = html.slice(m.index! + m[0].length);
    const same = new RegExp(`<(/?)${m[1]}\\b[^>]*>`, 'gi');
    let depth = 1;
    for (const end of rest.matchAll(same)) {
      depth += end[1] ? -1 : 1;
      if (!depth) return rest.slice(0, end.index);
    }
  }
  return null;
}
const byClass = (html: string, name: string) => element(html, a => (a.class ?? '').split(/\s+/).includes(name));
const classText = (html: string, name: string) => nullable(clean(byClass(html, name) ?? ''));
function absoluteUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try { const u = new URL(value, TANQEEB_ORIGIN); return isValidApplyUrl(u.href) ? u.href : null; }
  catch { return null; }
}
function jobUrl(value: string): string | null {
  const url = absoluteUrl(value);
  return url && isAllowedTanqeebUrl(url) && /\/jobs\/\d+\.html$/.test(url) ? url : null;
}

export function parseTanqeebListing(html: string, lang: 'en' | 'ar'): { cards: TanqeebCard[]; closedIds: string[] } {
  const found = new Map<string, TanqeebCard>();
  // JSON/script copies use escaped quotes and slashes; ids deduplicate those and mobile copies.
  const decoded = html.replace(/\\"/g, '"').replace(/\\\//g, '/');
  const add = (card: TanqeebCard) => {
    if (card.closed) { found.delete(card.id); closed.add(card.id); }
    else if (!closed.has(card.id) && !found.has(card.id)) found.set(card.id, card);
  };
  const closed = new Set<string>();
  for (const m of decoded.matchAll(/<[a-z][\w-]*\b[^>]*\bdata-job-name\s*=[^>]*>/gi)) {
    const a = attrs(m[0]);
    const id = a['data-job-id'];
    const url = jobUrl(a['data-job-url'] ?? '');
    if (!id || !/^\d+$/.test(id) || !url || !a['data-job-name']) continue;
    add({ id: id.replace(/^0+(?=\d)/, ''), url, title: a['data-job-name'], company: nullable(a['data-job-company']),
      country: nullable(a['data-job-country']),
      locationText: nullable(a['data-job-location'] ?? a['data-job-state']), dateText: nullable(a['data-job-date']),
      source: nullable(a['data-job-source']), contactEmail: nullable(a['data-job-contact-email']),
      applyUrl: absoluteUrl(a['data-job-apply-url']), confidential: /^(?:1|true)$/i.test(a['data-job-confidential']),
      closed: /^(?:1|true)$/i.test(a['data-job-closed']) });
  }
  if (lang === 'ar') {
    for (const m of decoded.matchAll(/<a\b([^>]*href\s*=\s*["'][^"']*\/jobs\/\d+\.html["'][^>]*)>([\s\S]*?)<\/a>/gi)) {
      const url = jobUrl(attrs(m[0]).href ?? '');
      const block = m[2];
      if (!url || !/latest-job-card/.test(block)) continue;
      const title = clean(block.match(/<h[2-6]\b[^>]*>([\s\S]*?)<\/h[2-6]>/i)?.[1] ?? '');
      if (!title) continue;
      add({ id: url.match(/\/0*(\d+)\.html$/)![1], url, title,
        country: null,
        company: classText(block, 'latest-job-company-name'), locationText: classText(block, 'latest-job-location-text'),
        dateText: classText(block, 'latest-job-date'), source: classText(block, 'latest-job-source'),
        contactEmail: null, applyUrl: null, confidential: false, closed: false });
    }
  }
  return { cards: [...found.values()], closedIds: [...closed] };
}

const DAY = 86_400_000;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
function absoluteDate(text: string): number | null {
  // Timestamps must specify an offset; a bare calendar date means Cairo midnight.
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(text)) {
    const t = Date.parse(text); return Number.isFinite(t) ? t : null;
  }
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const long = text.match(/^(\d{1,2})\s+(\p{L}+)\s+(\d{4})$/u);
  const month = long ? Math.max(MONTHS.indexOf(long[2]), AR_MONTHS.indexOf(long[2])) + 1 : 0;
  const ymd = iso ? text : long && month ? `${long[3]}-${String(month).padStart(2, '0')}-${long[1].padStart(2, '0')}` : null;
  if (!ymd) return null;
  const t = Date.parse(`${ymd}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === ymd ? businessStartOfDayMsForYmd(ymd) : null;
}
export function parseTanqeebDate(text: string, nowMs: number): { postedAtMs: number } | { ageLabel: string } {
  const label = clean(text).replace(/[٠-٩]/g, c => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c))).toLowerCase();
  const absolute = absoluteDate(label);
  if (absolute !== null) return { postedAtMs: absolute };
  const age = parseRelativeAge(label);
  if (age && !age.openEnded) {
    const units = { minute: 60_000, hour: 3_600_000, day: DAY, week: 7 * DAY, month: 30 * DAY };
    return { postedAtMs: nowMs - age.n * units[age.unit] };
  }
  const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const arWeekdays = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const target = Math.max(weekdays.indexOf(label), arWeekdays.indexOf(label));
  const yesterday = /^(?:yesterday|أمس|امس)$/.test(label);
  if (target >= 0 || yesterday) {
    const days = yesterday ? 1 : (weekdays.indexOf(businessWeekday(nowMs)) - target + 7) % 7;
    const localDate = Date.parse(`${businessYmd(nowMs)}T12:00:00Z`) - days * DAY;
    return { postedAtMs: businessStartOfDayMsForYmd(new Date(localDate).toISOString().slice(0, 10)) };
  }
  return { ageLabel: text };
}

type JsonObject = Record<string, unknown>;
const obj = (v: unknown): JsonObject => v && typeof v === 'object' && !Array.isArray(v) ? v as JsonObject : {};
const str = (v: unknown) => typeof v === 'string' ? nullable(v) : null;
export function parseTanqeebDetail(html: string): TanqeebDetail {
  let data: JsonObject = {};
  for (const m of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const json: unknown = JSON.parse(m[1]);
      const root = obj(json);
      const candidates = Array.isArray(json) ? json : Array.isArray(root['@graph']) ? root['@graph'] : [json];
      const job = candidates.map(obj).find(j => j['@type'] === 'JobPosting');
      if (job) { data = job; break; }
    } catch { /* A broken metadata block does not hide visible job text. */ }
  }
  const address = obj(obj(data.jobLocation).address);
  const visibleDescription = element(html, a => a.id === 'jobDescriptionBody');
  const publisherBlock = html.match(/(?:Publisher|الناشر)<\/span>\s*<span\b[^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? '';
  const publisher = nullable(clean(publisherBlock)) ?? str(attrs(publisherBlock.match(/<img\b[^>]*>/i)?.[0] ?? '').alt);
  const dateLabel = html.match(/(?:Post date|تاريخ النشر)<\/span>\s*<span\b[^>]*>([\s\S]*?)<\/span>/i)?.[1];
  const apply = [...html.matchAll(/<a\b[^>]*>/gi)].map(m => attrs(m[0]))
    .find(a => (a.class ?? '').split(/\s+/).includes('apply-btn'));
  const status = ['job-status', 'job-closed', 'alert-warning'].map(name => classText(html, name) ?? '').join(' ');
  return {
    // Explicit source status/expiry only; arbitrary text in the description is not closure.
    closed: /<[^>]+data-job-closed=["'](?:1|true)["'][^>]*>/i.test(html)
      || /\bthis (?:job|vacancy) (?:has (?:been )?|is )?(?:closed|expired|no longer available)\b|\bapplications? (?:are )?closed\b|انتهت صلاحية|تم [إا]غلاق|الوظيفة مغلقة|هذه الوظيفة لم تعد متاحة/i.test(status),
    validThroughMs: absoluteDate((str(data.validThrough) ?? '').toLowerCase()),
    title: classText(html, 'job-title-text') ?? str(data.title) ?? '',
    company: classText(html, 'job-meta-company') ?? str(obj(data.hiringOrganization).name),
    country: str(address.addressCountry) ?? str(obj(address.addressCountry).name),
    locationText: nullable([str(address.addressCountry), str(address.addressRegion), str(address.addressLocality)].filter(Boolean).join(', ')),
    description: clean(visibleDescription ?? str(data.description) ?? ''),
    postDateMs: absoluteDate((str(data.datePosted) ?? '').toLowerCase()) ?? (dateLabel ? absoluteDate(clean(dateLabel).toLowerCase()) : null),
    publisher, applyUrl: absoluteUrl(apply?.['data-url']) ?? absoluteUrl(apply?.href) ?? absoluteUrl(str(data.url)),
  };
}

const egypt = (s: string) => /^(?:eg|egy|egypt|egypt,? arab rep\.?|مصر)$/iu.test(s.trim());

/** URL region and site origin are not country evidence. Explicit countries override location guesses,
 * as in the Apify mapper; conflicting, foreign and unknown locations fail closed.
 */
function isEgyptJob(card: TanqeebCard, detail: TanqeebDetail): boolean {
  const countries = [card.country, detail.country].filter((s): s is string => Boolean(s?.trim()));
  if (countries.some(country => !egypt(country))) return false;
  const locations = [card.locationText, detail.locationText].filter((s): s is string => Boolean(s?.trim()));
  const places = locations.map(resolvePlace);
  if (places.some(place => place.nonEgypt || place.conflict)) return false;
  return countries.length > 0 || places.some(place => place.matched.length > 0)
    || locations.some(location => location.split(/[,،;|\n]|\s[-–—]\s/u).some(egypt));
}

export function tanqeebToRawPosting(card: TanqeebCard, detail: TanqeebDetail, observedAtMs: number): RawPosting | null {
  if (!isEgyptJob(card, detail)) return null;
  const date = parseTanqeebDate(card.dateText ?? '', observedAtMs);
  const applyLink = absoluteUrl(card.applyUrl) ?? absoluteUrl(detail.applyUrl) ?? card.url;
  return {
    source: 'tanqeeb', sourceJobId: card.id, sourceUrl: card.url, observedAtMs, title: detail.title || card.title,
    employerName: card.confidential ? null : detail.company ?? card.company, employerWebsite: null,
    publisher: card.source ?? detail.publisher, locationText: detail.locationText ?? card.locationText,
    description: detail.description.slice(0, MAX_POST_CHARS * 4), contactEmail: card.contactEmail,
    postedAtMs: detail.postDateMs ?? ('postedAtMs' in date ? date.postedAtMs : null),
    validThroughMs: detail.validThroughMs ?? null,
    ageLabel: 'ageLabel' in date ? nullable(date.ageLabel) : null,
    applyLink, applyOptions: [],
  };
}
