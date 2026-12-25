/**
 * Canonical roles and cities — the ONLY vocabulary a job-search request may be built from
 * (PLAN.md v1.4 S10: search requests carry no personal data). A customer's CV is mapped to these
 * ids; the ids, never the customer's words, become provider parameters.
 *
 * Also classifies a job title into a role (discipline) and a seniority band (B4, review V6).
 */
import { normalizeText } from '@/lib/funnel/arabic';
import type { SanadTrack } from '../tracks';

export type { SanadTrack };

export const SANAD_ROLE_IDS = [
  'acc_general', 'acc_cost', 'acc_audit',
  'acc_tax', 'acc_ap_ar', 'acc_treasury', 'acc_payroll', 'acc_inventory', 'acc_financial_analyst', 'acc_chief',
  'eng_civil', 'eng_architect', 'eng_mechanical', 'eng_electrical', 'eng_site', 'eng_technical_office', 'eng_sales',
  'eng_mep', 'eng_planning', 'eng_qs', 'eng_qaqc', 'eng_hse', 'eng_maintenance', 'eng_production', 'eng_project',
  'eng_agri', 'eng_telecom', 'eng_interior', 'eng_automation', 'eng_industrial',
  // Dec 17, 2026: the six tracks from the Egypt jobs-demand research (see ../tracks.ts).
  'sales_rep', 'sales_real_estate', 'sales_medical_rep', 'sales_key_account', 'sales_retail', 'sales_coordinator', 'sales_manager',
  'cs_agent', 'cs_telesales', 'cs_multilingual', 'cs_technical_support', 'cs_team_leader',
  'tech_software', 'tech_backend', 'tech_frontend', 'tech_mobile', 'tech_qa', 'tech_devops', 'tech_data', 'tech_ai',
  'tech_support', 'tech_security', 'tech_erp', 'tech_uiux', 'tech_pm',
  'mkt_general', 'mkt_digital', 'mkt_social', 'mkt_content', 'mkt_design', 'mkt_video',
  'hr_specialist', 'hr_recruiter', 'hr_manager', 'adm_office', 'adm_reception', 'adm_data_entry', 'adm_project',
  'scm_procurement', 'scm_supply_chain', 'scm_logistics', 'scm_warehouse', 'scm_worker',
  // Dec 24, 2026: the fields the campaign's customers asked for by name (DECISIONS #146).
  'sec_guard', 'sec_cctv', 'sec_supervisor', 'drv_driver', 'drv_delivery', 'drv_heavy',
  'hsp_waiter', 'hsp_chef', 'hsp_cashier', 'hsp_housekeeping', 'srv_cleaner', 'srv_office_boy',
  'trd_production', 'trd_operator', 'trd_electrician', 'trd_mechanic', 'trd_hvac', 'trd_quality', 'trd_plumber', 'trd_carpenter', 'trd_welder',
  'trd_sewing', // #164
  'trd_weaving', // #165
] as const;
export type SanadRoleId = (typeof SANAD_ROLE_IDS)[number];

export interface SanadRole {
  id: SanadRoleId;
  track: SanadTrack;
  /** English job title used in a search query. */
  queryEn: string;
  /** The search is sent in Arabic instead: these jobs are posted in Arabic («فرد امن» finds what «security guard» does not). */
  queryAr?: string;
  /** Title phrases (normalizeText form) that identify the role. */
  aliases: string[];
}

// These qualifiers identify a discipline only alongside an engineering function.
const QUALIFIERS = {
  eng_civil: ['civil', 'structural', 'انشائي'],
  eng_architect: ['architectural', 'معماريه', 'المعماري', 'المعماريه'],
  eng_mechanical: ['ductwork', 'duct', 'ducts', 'hvac', 'تكييف', 'التكييف', 'ميكانيكي', 'الميكانيكا'],
  eng_electrical: ['الكهرباء', 'كهربائي'],
  eng_mep: ['mep', 'plumbing', 'صحي', 'الصحي', 'fire fighting', 'firefighting', 'حريق', 'الحريق'],
};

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
    aliases: ['civil engineer', 'structural engineer', 'civil site engineer', 'مهندس مدني', 'مهندس انشائي', 'مدني', ...QUALIFIERS.eng_civil] },
  eng_architect: { id: 'eng_architect', track: 'engineering', queryEn: 'architect',
    aliases: ['architect', 'architectural engineer', 'interior architect', 'مهندس معماري', 'معماري',
      ...QUALIFIERS.eng_architect] },
  eng_mechanical: { id: 'eng_mechanical', track: 'engineering', queryEn: 'mechanical engineer',
    aliases: ['mechanical engineer', 'mechanical site engineer', 'hvac engineer', 'mechanical', 'مهندس ميكانيكا', 'مهندس ميكانيكي', 'ميكانيكا',
      ...QUALIFIERS.eng_mechanical] },
  eng_electrical: { id: 'eng_electrical', track: 'engineering', queryEn: 'electrical engineer',
    aliases: ['electrical engineer', 'electrical site engineer', 'elec eng', 'elv systems engineer', 'low current engineer', 'electrical', 'مهندس كهرباء', 'مهندس كهربا', 'كهرباء',
      ...QUALIFIERS.eng_electrical] },
  eng_site: { id: 'eng_site', track: 'engineering', queryEn: 'site engineer',
    aliases: ['site engineer', 'construction engineer', 'execution engineer', 'مهندس موقع', 'مهندس تنفيذ', 'مهندس تنفيذي'] },
  eng_technical_office: { id: 'eng_technical_office', track: 'engineering', queryEn: 'technical office engineer',
    aliases: ['technical office engineer', 'technical office', 'tender engineer', 'tendering engineer', 'مكتب فني', 'مهندس مكتب فني',
      'مهندس مناقصات', 'مناقصات'] },
  eng_sales: { id: 'eng_sales', track: 'engineering', queryEn: 'sales engineer',
    aliases: ['sales engineer', 'sales engineers', 'technical sales engineer', 'presales engineer', 'pre sales engineer',
      'business development engineer', 'مهندس مبيعات', 'مهندس مبيعات فني'] },
  eng_mep: { id: 'eng_mep', track: 'engineering', queryEn: 'MEP engineer',
    aliases: ['mep engineer', 'mep design', 'plumbing engineer', 'مهندس mep', 'مهندس صحي', ...QUALIFIERS.eng_mep] },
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
      'plc', 'scada', 'i&c', 'مهندس ميكاترونكس', 'مهندس ميكاترونيكس', 'مهندس تحكم', 'مهندس اجهزه دقيقه', 'ميكاترونكس', 'ميكاترونيكس', 'تحكم', 'اجهزه دقيقه'] },
  eng_industrial: { id: 'eng_industrial', track: 'engineering', queryEn: 'industrial engineer',
    aliases: ['industrial engineer', 'lean engineer', 'lean manufacturing engineer', 'continuous improvement engineer',
      'process improvement engineer', 'industrial', 'lean', 'lean manufacturing', 'continuous improvement', 'process improvement',
      'مهندس صناعي', 'هندسه صناعيه', 'صناعي'] },

  // ── Sales ──────────────────────────────────────────────────────────────────
  sales_rep: { id: 'sales_rep', track: 'sales', queryEn: 'sales representative',
    aliases: ['sales representative', 'sales representatives', 'sales rep', 'sales reps', 'sales executive', 'sales specialist',
      'sales agent', 'sales officer', 'sales consultant', 'sales associate', 'sales person', 'salesperson', 'salesman',
      'field sales', 'outdoor sales', 'indoor sales', 'inside sales', 'direct sales', 'b2b sales', 'b2c sales', 'fmcg sales',
      'sales', 'مندوب مبيعات', 'مندوبين مبيعات', 'مندوب مبيعات خارجي', 'مندوب بيع', 'مندوب سيلز', 'مندوب تسويق',
      'اخصائي مبيعات', 'مسوول مبيعات', 'موظف مبيعات', 'مبيعات', 'سيلز'] },
  sales_real_estate: { id: 'sales_real_estate', track: 'sales', queryEn: 'real estate sales',
    aliases: ['real estate sales', 'real estate consultant', 'real estate agent', 'real estate broker', 'real estate advisor',
      'property consultant', 'property advisor', 'property sales', 'مبيعات عقارات', 'مبيعات عقاري', 'سيلز عقارات',
      'مستشار عقاري', 'مستشار عقارات', 'مسوق عقاري', 'تسويق عقاري', 'وسيط عقاري'] },
  sales_medical_rep: { id: 'sales_medical_rep', track: 'sales', queryEn: 'medical representative',
    aliases: ['medical representative', 'medical representatives', 'medical rep', 'medical sales', 'pharmaceutical sales',
      'pharma sales', 'مندوب دعايه طبيه', 'مندوبين دعايه طبيه', 'مندوب طبي', 'دعايه طبيه'] },
  sales_key_account: { id: 'sales_key_account', track: 'sales', queryEn: 'key account manager',
    aliases: ['key account', 'key accounts', 'key account manager', 'key account executive', 'account manager',
      'account executive', 'business development', 'business developer', 'business development executive',
      'business development manager', 'business development specialist', 'partnerships manager', 'corporate sales',
      'مدير حسابات العملاء', 'تطوير الاعمال', 'تطوير اعمال', 'مدير تطوير الاعمال'] },
  sales_retail: { id: 'sales_retail', track: 'sales', queryEn: 'retail sales',
    aliases: ['retail sales', 'showroom sales', 'store sales', 'shop sales', 'sales advisor', 'retail associate',
      'مبيعات معرض', 'مبيعات معارض', 'مبيعات تجزئه', 'بائع', 'بائعه', 'بائعين'] },
  sales_coordinator: { id: 'sales_coordinator', track: 'sales', queryEn: 'sales coordinator',
    aliases: ['sales coordinator', 'sales admin', 'sales administrator', 'sales administration', 'sales support',
      'sales operations', 'منسق مبيعات', 'منسقه مبيعات', 'ادمن مبيعات'] },
  sales_manager: { id: 'sales_manager', track: 'sales', queryEn: 'sales manager',
    aliases: ['sales manager', 'sales supervisor', 'sales team leader', 'sales team lead', 'sales director', 'head of sales',
      'sales head', 'area sales manager', 'regional sales manager', 'sales section head',
      'مدير مبيعات', 'مشرف مبيعات', 'تيم ليدر مبيعات', 'رييس قسم المبيعات'] },

  // ── Customer service & call center ─────────────────────────────────────────
  cs_agent: { id: 'cs_agent', track: 'customer_service', queryEn: 'customer service',
    aliases: ['customer service', 'customer services', 'customer service representative', 'customer service agent',
      'customer care', 'customer support', 'customer success', 'client service', 'client services', 'customer experience',
      'call center', 'call centre', 'callcenter', 'contact center', 'contact centre', 'call center agent',
      'call center operator', 'call centre operator', 'contact center operator',
      'inbound agent', 'outbound agent', 'chat support', 'live chat', 'email support', 'moderator', 'moderators',
      'collection agent', 'collections agent', 'collection specialist', 'collections specialist',
      'خدمه عملاء', 'خدمه العملاء', 'كول سنتر', 'كول سينتر', 'مركز اتصال', 'مركز الاتصال', 'موظف خدمه عملاء', 'مودريتور'] },
  cs_telesales: { id: 'cs_telesales', track: 'customer_service', queryEn: 'telesales',
    aliases: ['telesales', 'tele sales', 'telemarketing', 'tele marketing', 'telemarketer', 'phone sales', 'outbound sales agent',
      'تلي سيلز', 'تيلي سيلز', 'تلى سيلز', 'مبيعات تليفونيه', 'مبيعات هاتفيه', 'تسويق تليفوني', 'تسويق هاتفي',
      'مبيعات عبر الهاتف', 'مبيعات بالتليفون', 'مبيعات بالتلفون', 'مبيعات بالهاتف'] },
  cs_multilingual: { id: 'cs_multilingual', track: 'customer_service', queryEn: 'German speaker customer service',
    aliases: ['german speaker', 'german speaking', 'german speakers', 'french speaker', 'french speaking', 'french speakers',
      'italian speaker', 'italian speaking', 'spanish speaker', 'spanish speaking', 'turkish speaker', 'dutch speaker',
      'portuguese speaker', 'german customer service', 'french customer service', 'italian customer service',
      'spanish customer service', 'german call center', 'french call center', 'bilingual customer service',
      'متحدث الماني', 'متحدث فرنسي', 'متحدث ايطالي', 'متحدث اسباني', 'خدمه عملاء الماني', 'خدمه عملاء فرنساوي', 'خدمه عملاء فرنسي'] },
  cs_technical_support: { id: 'cs_technical_support', track: 'customer_service', queryEn: 'technical support representative',
    aliases: ['technical support representative', 'technical support agent', 'technical support advisor',
      'technical support associate', 'tech support agent', 'tech support representative', 'technical customer support',
      'customer technical support', 'technical support call center'] },
  cs_team_leader: { id: 'cs_team_leader', track: 'customer_service', queryEn: 'call center team leader',
    aliases: ['call center team leader', 'call centre team leader', 'customer service team leader', 'contact center team leader',
      'call center supervisor', 'customer service supervisor', 'customer service manager', 'call center manager',
      'contact center manager', 'customer care manager', 'customer experience manager', 'customer success manager',
      'مشرف خدمه عملاء', 'مشرف كول سنتر', 'مدير خدمه العملاء', 'تيم ليدر كول سنتر', 'تيم ليدر خدمه عملاء'] },

  // ── Technology ─────────────────────────────────────────────────────────────
  tech_software: { id: 'tech_software', track: 'tech', queryEn: 'software engineer',
    aliases: ['software engineer', 'software engineers', 'software developer', 'software development engineer',
      'full stack', 'fullstack', 'web developer', 'software programmer', 'computer programmer', 'web programmer',
      'software architect', 'solution architect', 'solutions architect', 'enterprise architect', 'embedded software',
      'rpa developer', 'game developer', 'مهندس برمجيات', 'مطور برمجيات', 'مطور ويب', 'مبرمج ويب', 'مطور مواقع', 'مبرمج مواقع', 'مطور برامج', 'مبرمج برمجيات', 'مبرمجين'] },
  tech_backend: { id: 'tech_backend', track: 'tech', queryEn: 'backend developer',
    aliases: ['backend', 'back end', 'backend developer', 'backend engineer', 'php developer', 'python developer',
      'java developer', 'net developer', 'dotnet developer', 'asp net developer', 'node js developer', 'nodejs developer',
      'laravel developer', 'django developer', 'golang developer', 'go developer', 'ruby developer', 'api developer',
      'مبرمج php', 'مبرمج بايثون', 'مبرمج جافا', 'مطور باك اند', 'باك اند'] },
  tech_frontend: { id: 'tech_frontend', track: 'tech', queryEn: 'frontend developer',
    aliases: ['frontend', 'front end', 'frontend developer', 'frontend engineer', 'react developer', 'react js developer',
      'angular developer', 'vue developer', 'vue js developer', 'javascript developer', 'typescript developer',
      'wordpress developer', 'shopify developer', 'مطور فرونت اند', 'فرونت اند'] },
  tech_mobile: { id: 'tech_mobile', track: 'tech', queryEn: 'mobile developer',
    aliases: ['mobile developer', 'mobile app developer', 'mobile application developer', 'mobile software engineer',
      'flutter', 'flutter developer', 'android developer', 'android engineer', 'ios developer', 'ios engineer',
      'react native', 'kotlin developer', 'swift developer', 'مبرمج اندرويد', 'مبرمج تطبيقات', 'مطور تطبيقات', 'مطور فلاتر'] },
  tech_qa: { id: 'tech_qa', track: 'tech', queryEn: 'software tester',
    aliases: ['software tester', 'software testing', 'software test engineer', 'software qa', 'software quality assurance',
      'software quality engineer', 'qa automation', 'automation tester', 'test automation', 'automation testing',
      'manual tester', 'manual testing', 'software qc', 'qa tester', 'sdet', 'mobile tester', 'web tester', 'game tester',
      'اختبار البرمجيات', 'مختبر برمجيات'] },
  tech_devops: { id: 'tech_devops', track: 'tech', queryEn: 'devops engineer',
    aliases: ['devops', 'dev ops', 'cloud engineer', 'cloud architect', 'site reliability', 'sre',
      'aws engineer', 'azure engineer', 'kubernetes', 'ديف اوبس'] },
  tech_data: { id: 'tech_data', track: 'tech', queryEn: 'data analyst',
    aliases: ['data analyst', 'data analysts', 'data analytics', 'bi analyst', 'bi developer', 'business intelligence',
      'power bi developer', 'business analyst', 'data engineer', 'data architect', 'big data',
      'data warehouse', 'data warehousing', 'etl developer',
      'محلل بيانات', 'تحليل بيانات', 'محلل اعمال'] },
  tech_ai: { id: 'tech_ai', track: 'tech', queryEn: 'AI engineer',
    aliases: ['ai engineer', 'ai developer', 'ai specialist', 'artificial intelligence', 'machine learning', 'ml engineer',
      'data scientist', 'deep learning', 'computer vision', 'nlp engineer', 'generative ai', 'llm engineer', 'prompt engineer',
      'مهندس ذكاء اصطناعي', 'ذكاء اصطناعي'] },
  tech_support: { id: 'tech_support', track: 'tech', queryEn: 'IT support',
    aliases: ['it support', 'it specialist', 'it technician', 'it officer', 'it engineer', 'it administrator', 'it helpdesk',
      'it manager', 'it supervisor', 'help desk', 'helpdesk', 'desktop support', 'service desk', 'technical support engineer',
      'technical support specialist', 'system administrator', 'systems administrator', 'sysadmin', 'network administrator',
      'database administrator', 'dba', 'دعم فني', 'الدعم الفني', 'فني كمبيوتر',
      'مسوول it', 'مسوول تكنولوجيا المعلومات', 'تكنولوجيا المعلومات', 'نظم معلومات'] },
  tech_security: { id: 'tech_security', track: 'tech', queryEn: 'cyber security',
    aliases: ['cyber security', 'cybersecurity', 'information security', 'security analyst', 'soc analyst', 'soc engineer',
      'penetration tester', 'pentester', 'network security', 'security operations center', 'امن معلومات', 'امن المعلومات',
      'امن سيبراني', 'الامن السيبراني'] },
  tech_erp: { id: 'tech_erp', track: 'tech', queryEn: 'ERP consultant',
    aliases: ['erp consultant', 'erp specialist', 'erp developer', 'erp implementation', 'erp functional', 'odoo developer',
      'odoo consultant', 'odoo functional', 'odoo implementer', 'odoo specialist', 'sap consultant', 'sap functional',
      'sap abap', 'sap fico', 'sap mm', 'sap sd', 'oracle consultant', 'dynamics consultant', 'crm consultant',
      'salesforce developer', 'salesforce administrator', 'مطور odoo', 'استشاري erp'] },
  tech_uiux: { id: 'tech_uiux', track: 'tech', queryEn: 'UI UX designer',
    aliases: ['ui ux', 'ux ui', 'ui ux designer', 'ux designer', 'ui designer', 'ux researcher', 'ux writer',
      'مصمم ui', 'مصمم ux'] },
  tech_pm: { id: 'tech_pm', track: 'tech', queryEn: 'scrum master',
    aliases: ['product owner', 'scrum master', 'agile coach', 'it project manager', 'technical project manager',
      'software project manager', 'digital project manager', 'technical product manager', 'software product manager'] },

  // ── Marketing & design ─────────────────────────────────────────────────────
  mkt_general: { id: 'mkt_general', track: 'marketing', queryEn: 'marketing specialist',
    aliases: ['marketing specialist', 'marketing executive', 'marketing coordinator', 'marketing officer', 'marketing manager',
      'marketing supervisor', 'marketing team leader', 'marketing director', 'head of marketing', 'brand manager',
      'brand specialist', 'trade marketing', 'marketing communications', 'marcom', 'marketing',
      'اخصائي تسويق', 'مسوول تسويق', 'مدير تسويق', 'منسق تسويق', 'تسويق', 'التسويق'] },
  mkt_digital: { id: 'mkt_digital', track: 'marketing', queryEn: 'digital marketing specialist',
    aliases: ['digital marketing', 'digital marketer', 'online marketing', 'e marketing', 'performance marketing',
      'performance marketer', 'media buyer', 'media buying', 'paid media', 'ppc', 'sem specialist', 'seo', 'seo specialist',
      'growth marketing', 'growth marketer', 'email marketing', 'تسويق الكتروني', 'تسويق رقمي', 'تسويق ديجيتال', 'ميديا باير',
      'مسوق الكتروني'] },
  mkt_social: { id: 'mkt_social', track: 'marketing', queryEn: 'social media specialist',
    aliases: ['social media', 'social media specialist', 'social media executive', 'social media manager', 'community manager',
      'community management', 'سوشيال ميديا', 'السوشيال ميديا'] },
  mkt_content: { id: 'mkt_content', track: 'marketing', queryEn: 'content writer',
    aliases: ['content writer', 'content creator', 'content specialist', 'content marketing', 'content manager',
      'copywriter', 'copy writer', 'creative writer', 'script writer', 'scriptwriter',
      'كاتب محتوي', 'صانع محتوي', 'كونتنت كريتور', 'كونتنت رايتر', 'كوبي رايتر'] },
  mkt_design: { id: 'mkt_design', track: 'marketing', queryEn: 'graphic designer',
    aliases: ['graphic designer', 'graphic design', 'graphics designer', 'visual designer', 'art director', 'web designer',
      'packaging designer', 'illustrator', 'مصمم جرافيك', 'مصممه جرافيك', 'جرافيك ديزاينر', 'مصمم جرافيكس', 'مصممين جرافيك'] },
  mkt_video: { id: 'mkt_video', track: 'marketing', queryEn: 'video editor',
    aliases: ['video editor', 'video editing', 'motion graphics', 'motion graphic', 'motion designer', 'videographer',
      'video producer', 'مونتير', 'مونتاج', 'موشن جرافيك', 'محرر فيديو'] },

  // ── HR & administration ────────────────────────────────────────────────────
  hr_specialist: { id: 'hr_specialist', track: 'hr_admin', queryEn: 'HR specialist',
    aliases: ['hr specialist', 'hr generalist', 'hr officer', 'hr coordinator', 'hr executive', 'hr assistant', 'hr intern',
      'hr admin', 'hr business partner', 'hrbp', 'hris', 'human resources', 'human resource', 'personnel specialist',
      'personnel officer', 'compensation and benefits', 'training specialist', 'learning and development',
      'موارد بشريه', 'الموارد البشريه', 'اخصائي موارد بشريه', 'شوون عاملين', 'شوون العاملين', 'اخصائي شوون العاملين'] },
  hr_recruiter: { id: 'hr_recruiter', track: 'hr_admin', queryEn: 'recruiter',
    aliases: ['recruiter', 'recruiters', 'recruitment specialist', 'recruitment officer', 'recruitment coordinator',
      'talent acquisition', 'headhunter', 'technical recruiter', 'talent sourcing', 'sourcer',
      'head of recruitment', 'recruitment manager', 'talent acquisition manager', 'اخصائي توظيف', 'مسوول توظيف', 'موظف توظيف'] },
  hr_manager: { id: 'hr_manager', track: 'hr_admin', queryEn: 'HR manager',
    aliases: ['hr manager', 'human resources manager', 'human resource manager', 'hr supervisor', 'hr director', 'head of hr',
      'hr team leader', 'hr section head', 'personnel manager', 'مدير موارد بشريه', 'مدير الموارد البشريه',
      'مدير شوون العاملين', 'مدير شوون عاملين', 'مشرف موارد بشريه'] },
  adm_office: { id: 'adm_office', track: 'hr_admin', queryEn: 'administrative assistant',
    aliases: ['administrative assistant', 'admin assistant', 'administration assistant', 'administrative specialist',
      'admin specialist', 'admin officer', 'administrative officer', 'administration officer', 'office administrator',
      'office manager', 'office coordinator', 'office assistant', 'executive assistant', 'personal assistant',
      'executive secretary', 'secretary', 'admin coordinator', 'سكرتير', 'سكرتيره', 'سكرتاريه', 'مساعد اداري',
      'موظف اداري', 'موظفه اداريه', 'موظفين اداريين', 'مسوول اداري', 'شوون اداريه', 'مدير مكتب'] },
  adm_reception: { id: 'adm_reception', track: 'hr_admin', queryEn: 'receptionist',
    aliases: ['receptionist', 'receptionists', 'front desk', 'front office agent', 'front office receptionist', 'موظف استقبال', 'موظفه استقبال',
      'موظفين استقبال', 'ريسبشن', 'ريسيبشن'] },
  adm_data_entry: { id: 'adm_data_entry', track: 'hr_admin', queryEn: 'data entry',
    aliases: ['data entry', 'data entry specialist', 'data entry clerk', 'data entry operator', 'typist',
      'مدخل بيانات', 'ادخال بيانات', 'داتا انتري'] },
  // Owner Dec 17 (DECISIONS #111, 7-ب): a project/product manager title with no field of its own is administration.
  // A field wins first: IT/software → tech_pm, sales/marketing/supply chain → theirs, construction/site → not served.
  adm_project: { id: 'adm_project', track: 'hr_admin', queryEn: 'project manager',
    aliases: ['project manager', 'projects manager', 'product manager', 'program manager', 'programme manager',
      'project coordinator', 'projects coordinator', 'project management', 'pmo', 'project officer',
      'مدير مشروع', 'مدير مشروعات', 'مدير مشاريع', 'مدير المشروع', 'مدير المشروعات', 'مدير المشاريع',
      'مدير منتج', 'مدير المنتج', 'منسق مشروعات', 'منسق مشاريع', 'منسق مشروع'] },

  // ── Purchasing, warehouses & logistics ─────────────────────────────────────
  scm_procurement: { id: 'scm_procurement', track: 'supply_chain', queryEn: 'procurement specialist',
    aliases: ['procurement', 'procurement specialist', 'procurement officer', 'procurement engineer', 'purchasing',
      'purchasing specialist', 'purchasing officer', 'purchasing coordinator', 'purchasing manager', 'purchase specialist',
      'purchaser', 'buyer', 'sourcing specialist', 'sourcing', 'purchasing engineer', 'sourcing engineer', 'مشتريات', 'المشتريات',
      'اخصائي مشتريات', 'مسوول مشتريات', 'مندوب مشتريات', 'مدير مشتريات', 'مهندس مشتريات'] },
  scm_supply_chain: { id: 'scm_supply_chain', track: 'supply_chain', queryEn: 'supply chain specialist',
    aliases: ['supply chain', 'supply planner', 'supply planning', 'demand planner', 'demand planning', 'material planner',
      'materials planner', 'supply chain engineer', 'سلاسل امداد', 'سلاسل الامداد', 'سلسله الامداد', 'سلسله التوريد'] },
  scm_logistics: { id: 'scm_logistics', track: 'supply_chain', queryEn: 'logistics coordinator',
    aliases: ['logistics', 'logistic', 'logistics engineer', 'logistics coordinator', 'logistics specialist', 'logistics manager', 'shipping coordinator',
      'shipping specialist', 'import export', 'import and export', 'freight forwarding', 'freight', 'customs clearance',
      'customs broker', 'dispatcher', 'fleet coordinator', 'لوجستيات', 'لوجيستيات', 'اللوجستيات', 'استيراد وتصدير',
      'تخليص جمركي', 'شحن دولي'] },
  scm_warehouse: { id: 'scm_warehouse', track: 'supply_chain', queryEn: 'storekeeper',
    aliases: ['warehouse', 'warehouse keeper', 'warehouse supervisor', 'warehouse manager', 'warehouse specialist',
      'warehouse coordinator', 'storekeeper', 'store keeper', 'stores keeper', 'stock controller', 'inventory controller',
      'inventory specialist', 'inventory control', 'امين مخزن', 'امين مخازن', 'مسوول مخازن', 'مشرف مخازن', 'مدير مخازن',
      'مخازن', 'مخزن', 'امين مستودع', 'مدير مستودع', 'مراقب مخزون'] },

  // ── Dec 24, 2026: fields the campaign asked for by name (DECISIONS #146) ────
  scm_worker: { id: 'scm_worker', track: 'supply_chain', queryEn: 'warehouse worker', queryAr: 'عامل مخزن',
    aliases: ['warehouse worker', 'warehouse workers', 'warehouse helper', 'warehouse loader', 'order picker', 'picker packer', 'عامل مخزن', 'عامل مخازن',
      'عمال مخزن', 'عمال مخازن', 'عمال المخازن', 'عامل بالمخازن', 'عامل بالمخزن', 'محضر طلبات', 'محضر اوردرات', 'تحضير طلبات', 'تحضير اوردرات', 'تحميل وتفريغ',
      'تحميل و تفريغ', 'عامل تحميل', 'عمال تحميل', 'عامل استلام', 'عمال استلام', 'موظف استلام'] },
  sec_supervisor: { id: 'sec_supervisor', track: 'security', queryEn: 'security supervisor', queryAr: 'مشرف امن',
    aliases: ['security supervisor', 'security manager', 'security team leader', 'مشرف امن', 'مشرفين امن', 'مدير امن', 'مدير الامن', 'مدير اداره الامن', 'رييس امن', 'مشرف امن وحراسه'] },
  sec_cctv: { id: 'sec_cctv', track: 'security', queryEn: 'cctv operator', queryAr: 'مراقب كاميرات',
    aliases: ['cctv operator', 'cctv specialist', 'cctv monitor', 'مراقب كاميرات', 'مراقبه كاميرات', 'مراقبين كاميرات', 'مشرف كاميرات', 'مشغل كاميرات'] },
  sec_guard: { id: 'sec_guard', track: 'security', queryEn: 'security guard', queryAr: 'فرد امن',
    aliases: ['security guard', 'security guards', 'security officer', 'security officers', 'security personnel', 'security agent', 'فرد امن', 'افراد امن', 'فردين امن', 'افراد الامن',
      'موظف امن', 'موظفين امن', 'مراقب امن', 'مراقبين امن', 'ضابط امن', 'امن اداري', 'امن داخلي', 'امن وحراسه', 'امن و حراسه', 'حارس', 'حراس', 'حراسه', 'الحراسه', 'امن', 'الامن', 'بواب', 'غفير', 'خفير'] },
  drv_heavy: { id: 'drv_heavy', track: 'driving', queryEn: 'forklift driver', queryAr: 'سائق كلارك',
    aliases: ['forklift', 'forklift driver', 'forklift operator', 'crane operator', 'loader operator', 'excavator operator', 'heavy equipment operator', 'سائق كلارك', 'كلارك', 'فوركلفت',
      'فوركليفت', 'رافعه شوكيه', 'ريتش تراك', 'سائق ونش', 'ونش', 'سائق اوناش', 'سائق لودر', 'لودر', 'سائق حفار', 'سائق معدات ثقيله', 'مشغل معدات ثقيله', 'سائق جرار'] },
  drv_delivery: { id: 'drv_delivery', track: 'driving', queryEn: 'delivery driver', queryAr: 'مندوب توصيل',
    aliases: ['delivery driver', 'delivery drivers', 'delivery rider', 'delivery man', 'delivery boy', 'delivery representative', 'delivery agent', 'courier', 'couriers', 'مندوب توصيل', 'مناديب توصيل',
      'مندوبين توصيل', 'مندوب تسليم', 'مناديب تسليم', 'مندوبين تسليم', 'مندوب توزيع', 'مناديب توزيع', 'مندوب شحن', 'مناديب شحن', 'توصيل طلبات', 'توصيل الطلبات', 'دليفري', 'ديليفري', 'طيار', 'طيارين'] },
  drv_driver: { id: 'drv_driver', track: 'driving', queryEn: 'driver', queryAr: 'سائق',
    aliases: ['driver', 'drivers', 'chauffeur', 'سائق', 'سائقين', 'سواق', 'سواقين', 'ليموزين'] },
  hsp_cashier: { id: 'hsp_cashier', track: 'hospitality', queryEn: 'cashier', queryAr: 'كاشير',
    aliases: ['cashier', 'cashiers', 'كاشير', 'كاشيره', 'كاشيرات'] },
  hsp_housekeeping: { id: 'hsp_housekeeping', track: 'hospitality', queryEn: 'housekeeping', queryAr: 'هاوس كيبنج',
    aliases: ['housekeeping', 'house keeping', 'housekeeper', 'room attendant', 'steward', 'stewards', 'kitchen steward', 'هاوس كيبنج', 'هاوس كيبينج', 'هاوس كيبنغ', 'استيوارد', 'ستيوارد', 'ستيورد',
      'خدمه غرف', 'خدمه الغرف', 'تدبير داخلي', 'نظافه غرف', 'تنظيف غرف'] },
  hsp_chef: { id: 'hsp_chef', track: 'hospitality', queryEn: 'chef', queryAr: 'شيف',
    aliases: ['chef', 'chefs', 'sous chef', 'commis chef', 'cook', 'cooks', 'baker', 'butcher', 'شيف', 'شيفات', 'مساعد شيف', 'طباخ', 'طباخه', 'طباخين', 'خباز', 'فران', 'جزار', 'حلواني', 'كوميه', 'كومي شيف'] },
  hsp_waiter: { id: 'hsp_waiter', track: 'hospitality', queryEn: 'waiter', queryAr: 'ويتر',
    aliases: ['waiter', 'waiters', 'waitress', 'barista', 'baristas', 'captain order', 'crew member', 'crew members', 'restaurant crew', 'restaurant host', 'hostess', 'ويتر', 'ويترز', 'ويترس', 'باريستا', 'بارستا',
      'كابتن صاله', 'كابتن اوردر', 'عضو فريق', 'كرو', 'مضيف مطعم', 'جرسون', 'جرسونات'] },
  srv_office_boy: { id: 'srv_office_boy', track: 'services', queryEn: 'office boy', queryAr: 'عامل بوفيه',
    aliases: ['office boy', 'office boys', 'office girl', 'tea boy', 'اوفيس بوي', 'اوفس بوي', 'عامل بوفيه', 'عامله بوفيه', 'عاملات بوفيه', 'عمال بوفيه', 'موظف بوفيه', 'موظفه بوفيه', 'بوفيه', 'البوفيه'] },
  srv_cleaner: { id: 'srv_cleaner', track: 'services', queryEn: 'cleaner', queryAr: 'عامل نظافة',
    aliases: ['cleaner', 'cleaners', 'cleaning worker', 'cleaning workers', 'cleaning staff', 'cleaning supervisor', 'janitor', 'عامل نظافه', 'عامله نظافه', 'عمال نظافه', 'عاملات نظافه', 'مشرف نظافه', 'موظف نظافه', 'موظفه نظافه', 'موظفات نظافه', 'مسوول نظافه', 'نظافه', 'النظافه',
      'عامل خدمات', 'عمال خدمات', 'عامله خدمات', 'خدمات معاونه'] },
  trd_quality: { id: 'trd_quality', track: 'trades', queryEn: 'quality inspector', queryAr: 'مراقب جودة',
    aliases: ['quality inspector', 'quality inspectors', 'qc inspector', 'quality controller', 'quality control specialist', 'quality control inspector', 'مراقب جوده', 'مراقبه جوده', 'مراقبين جوده', 'مراقبي جوده',
      'مسوول جوده', 'اخصائي جوده', 'مشرف جوده', 'فني جوده', 'عمال فرز', 'عامل فرز', 'عامل جوده', 'عمال جوده'] },
  trd_electrician: { id: 'trd_electrician', track: 'trades', queryEn: 'electrician', queryAr: 'فني كهرباء',
    aliases: ['electrician', 'electricians', 'electrical technician', 'electrical technicians', 'electrical maintenance technician', 'electrical control maintenance technician', 'فني كهرباء', 'فنيين كهرباء', 'فني كهربائي', 'كهربائي',
      'كهربائيين', 'فني صيانه كهرباء', 'فني صيانه كهربائيه', 'مساعد كهربائي', 'فني كنترول', 'فني سلسيون', 'فني اول كهرباء', 'فني عام كهرباء'] },
  trd_hvac: { id: 'trd_hvac', track: 'trades', queryEn: 'hvac technician', queryAr: 'فني تكييف وتبريد',
    aliases: ['hvac technician', 'hvac technicians', 'ac technician', 'refrigeration technician', 'فني تكييف', 'فنيين تكييف', 'فني تكييفات', 'فني تبريد', 'فنيين تبريد', 'فني صيانه تبريد', 'فني صيانه تكييف', 'فني صيانه تكييفات',
      'فني صيانه غرف', 'فني تلاجات', 'فني ثلاجات', 'فني اول تكييف'] },
  trd_operator: { id: 'trd_operator', track: 'trades', queryEn: 'machine operator', queryAr: 'مشغل ماكينات',
    aliases: ['machine operator', 'machine operators', 'cnc operator', 'cnc technician', 'production operator', 'مشغل ماكينه', 'مشغل ماكينات', 'مشغلين ماكينات', 'مشغلي ماكينات', 'فني تشغيل', 'فنيين تشغيل', 'فني cnc',
      'فنيين cnc', 'مشغل cnc', 'مشغل فريزه', 'فني خراطه', 'خراط', 'فني مكبس', 'فني مكابس', 'فني حقن', 'فنيين حقن', 'عامل مكابس', 'فني فرايز'] },
  trd_mechanic: { id: 'trd_mechanic', track: 'trades', queryEn: 'maintenance technician', queryAr: 'فني صيانة ميكانيكا',
    aliases: ['maintenance technician', 'maintenance technicians', 'mechanical technician', 'mechanical technicians', 'mechanic', 'mechanics', 'فني ميكانيكا', 'فنيين ميكانيكا', 'فني ميكانيكي', 'ميكانيكي', 'ميكانيكيين',
      'فني صيانه', 'فنيين صيانه', 'فني سيارات', 'ميكانيكا سيارات', 'فني اول ميكانيكا', 'عامل صيانه', 'عمال صيانه'] },
  trd_plumber: { id: 'trd_plumber', track: 'trades', queryEn: 'plumber', queryAr: 'سباك',
    aliases: ['plumber', 'plumbers', 'plumbing technician', 'سباك', 'سباكين', 'فني سباكه', 'فنيين سباكه', 'فني اول سباكه'] },
  trd_carpenter: { id: 'trd_carpenter', track: 'trades', queryEn: 'carpenter', queryAr: 'نجار',
    aliases: ['carpenter', 'carpenters', 'نجار', 'نجارين', 'فني نجاره', 'مساعد نجار'] },
  trd_welder: { id: 'trd_welder', track: 'trades', queryEn: 'welder', queryAr: 'فني لحام',
    aliases: ['welder', 'welders', 'welding technician', 'فني لحام', 'فنيين لحام', 'لحام', 'حداد', 'حدادين', 'فني حداده', 'فني لحامات'] },
  trd_sewing: { id: 'trd_sewing', track: 'trades', queryEn: 'sewing machine operator', queryAr: 'عامل خياطة',
    aliases: ['خياطه', 'خياط', 'ترزي', 'خياطين', 'خياطات', 'ترزيه', 'حياكه', 'سنجر', 'اوفرلوك', 'عامل اوفر', 'عمال اوفر', 'ماكينه اوفر', 'عامل اورليه', 'عمال اورليه', 'عامل كبسون', 'عامل مقص', 'مقصدار', 'تطريز',
      'باترونيست', 'مكواه', 'مكوجي', 'sewing', 'tailor', 'tailors', 'seamstress'] },
  trd_weaving: { id: 'trd_weaving', track: 'trades', queryEn: 'weaving machine operator', queryAr: 'عامل نسيج',
    aliases: ['نسيج', 'نساج', 'نساجين', 'عامل غزل', 'عمال غزل', 'غزل ونسيج', 'الغزل والنسيج', 'weaver', 'weavers', 'weaving'] },
  trd_production: { id: 'trd_production', track: 'trades', queryEn: 'production worker', queryAr: 'عامل انتاج',
    aliases: ['production worker', 'production workers', 'production technician', 'factory worker', 'factory workers', 'packing worker', 'packing workers', 'packaging worker', 'packaging workers', 'عامل انتاج', 'عمال انتاج',
      'وعمال انتاج', 'عاملات انتاج', 'عمال الانتاج', 'فني انتاج', 'فنيين انتاج', 'عامل تعبئه', 'عمال تعبئه', 'لعمال تعبئه', 'تعبئه وتغليف', 'تعبئه و تغليف', 'تغليف وتعبئه', 'تغليف و تعبئه', 'عمال مصنع', 'عمال مصانع', 'عمال لمصنع', 'عمال لمصانع',
      'عمال تجميع', 'عامل مصنع', 'فني تجميع', 'مشغل انتاج', 'مشغلي انتاج', 'مشغلين انتاج'] },
};

/** Disciplines beat functions; specific accounting roles beat general accounting. */
const CLASSIFY_ORDER: SanadRoleId[] = [
  // Software titles name their field outright, so they go first: «Software QA Engineer» is testing, not QA/QC,
  // and «Network Security Engineer» is security, not telecom. Their aliases are software-only phrases.
  'tech_qa', 'tech_security', 'tech_devops', 'tech_ai', 'tech_erp', 'tech_uiux', 'tech_mobile', 'tech_backend',
  'tech_frontend', 'tech_data', 'tech_pm', 'tech_support', 'tech_software',
  // A discipline beats a function: «Senior Electrical Engineer - Technical Office» is electrical.
  'eng_architect', 'eng_mechanical', 'eng_electrical', 'eng_civil',
  'eng_agri', 'eng_telecom', 'eng_interior', 'eng_automation', 'eng_industrial',
  'eng_maintenance', 'eng_production', 'eng_qaqc', 'eng_hse', 'eng_sales',
  'eng_mep', 'eng_planning', 'eng_qs', 'eng_project', 'eng_technical_office', 'eng_site',
  // A till is a till even when the title adds «خزينة» or «مبيعات»; «محاسب كاشير» is an accountant (classifyRole).
  'hsp_cashier',
  'acc_cost', 'acc_audit', 'acc_tax', 'acc_ap_ar', 'acc_treasury', 'acc_payroll', 'acc_inventory',
  'acc_financial_analyst', 'acc_chief', 'acc_general',
  // The other tracks come after engineering and accounting («Sales Engineer», «محاسب مبيعات», «Warehouse Accountant»).
  // Call-center work before sales («Telesales», «Customer Service & Sales»), sales before marketing
  // («Sales & Marketing», «مندوب تسويق»), HR before purchasing («Talent Sourcing»). Inside a track the
  // specific role beats the broad one: «Real Estate Sales Manager» is real estate, «HR Admin» is HR.
  'cs_team_leader', 'cs_multilingual', 'cs_technical_support', 'cs_telesales', 'cs_agent',
  'sales_medical_rep', 'sales_real_estate', 'sales_manager', 'sales_key_account', 'sales_coordinator', 'sales_retail', 'sales_rep',
  'mkt_video', 'mkt_design', 'mkt_content', 'mkt_social', 'mkt_digital', 'mkt_general',
  'hr_manager', 'hr_recruiter', 'hr_specialist', 'adm_data_entry', 'adm_reception', 'adm_office',
  // Trades, drivers, guards, kitchens and cleaning before warehouses («أمن مخزن», «سائق مخازن»); inside them the named job before the broad one.
  'trd_electrician', 'trd_hvac', 'trd_quality', 'trd_plumber', 'trd_carpenter', 'trd_welder', 'trd_sewing', 'trd_weaving', 'trd_operator', 'trd_mechanic', 'trd_production',
  'drv_heavy', 'drv_delivery', 'drv_driver', 'sec_cctv', 'sec_supervisor', 'sec_guard',
  'hsp_housekeeping', 'hsp_chef', 'hsp_waiter', 'srv_office_boy', 'srv_cleaner',
  'scm_supply_chain', 'scm_logistics', 'scm_procurement', 'scm_warehouse', 'scm_worker',
  // Last: only a project/product manager title no other role claimed.
  'adm_project',
];

// Bare discipline words need an engineering signal; occupational phrases (e.g. agronomist,
// interior designer, agriculture quality manager) identify a served specialty on their own.
const GATED_ENGINEERING_ALIASES = new Set([
  ...Object.values(QUALIFIERS).flat(),
  'agronomy', 'horticulture', 'agricultural', 'agriculture', 'landscape',
  'telecom', 'telecommunications', 'communications', 'electronics', 'rf', 'drive test', 'transmission',
  'core network', 'network', 'cs core', 'ims', 'svc', 'اتصالات', 'الكترونيات',
  'interior design', 'fit out', 'finishing', 'ديكور', 'تشطيبات',
  'automation', 'mechatronics', 'instrumentation', 'plc', 'scada', 'i&c',
  'ميكاترونكس', 'ميكاترونيكس', 'تحكم', 'اجهزه دقيقه',
  'industrial', 'lean', 'lean manufacturing', 'continuous improvement', 'process improvement', 'صناعي',
]);
const NEW_SPECIALTY_IDS: readonly SanadRoleId[] = ['eng_agri', 'eng_telecom', 'eng_interior', 'eng_automation', 'eng_industrial'];
// Function tracks (not a discipline). An engineer title reaches them only through an alias that says engineer
// («Procurement Engineer»): «Front Office IPBB Engineer», «Systems Engineer Logistics» and a telecom post that names
// its «recruiter» stay engineering titles (prod titles, Dec 17).
const FUNCTION_TRACKS: ReadonlySet<SanadTrack> = new Set(['sales', 'customer_service', 'marketing', 'hr_admin', 'supply_chain']);
/** Work with the hands, the wheel or the till. Never an engineer's title, and a driving licence asked of somebody else is not a driver. */
export const WORKER_TRACKS: ReadonlySet<SanadTrack> = new Set(['security', 'driving', 'hospitality', 'services', 'trades']);
// One word that is also part of ordinary sentences («الإشراف على نظافة الصالات», «قواعد الأمن»): it names the job only in a short title.
const SHORT_TITLE_ONLY: ReadonlySet<string> = new Set(['امن', 'الامن', 'نظافه', 'النظافه', 'بوفيه', 'البوفيه', 'لحام', 'طيار', 'كرو', 'خدمات معاونه']);
const DRIVER_WORD = / (?:سائق|سائقين|سواق|سواقين|drivers?|forklift|كلارك) /u;
const ENGINEER_WORD = / (?:engineers?|eng|مهندس|مهندسه|مهندسين|مهندسون) /u;
// A recruitment agency's name («X for Recruitment & Human Resources», «للتوظيف») heads its post; the jobs it lists
// are not HR jobs.
// Network marketing (MLM) is not a marketing or sales vacancy Sanad applies to.
const NETWORK_MARKETING = / (?:network marketing|multi level marketing|mlm|تسويق شبكي|التسويق الشبكي) /u;
// Only «for …» names an agency: «Head of HR» is an HR manager (review, Dec 17).
const RECRUITMENT_AGENCY = / for (?:recruitment|recruiting|employment|manpower|hr|human resources) | recruitment (?:agency|agencies|company|services|solutions|consultancy|consultants|consulting) | للتوظيف | الحاق العماله /u;

// One message or title goes through dozens of matchers in a row: keep the last one only.
let lastText: string | undefined, lastWords = '';
function words(text: string): string {
  if (text !== lastText) {
    lastWords = ` ${normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim()} `;
    lastText = text;
  }
  return lastWords;
}
/** The fixed role vocabulary, normalised once. */
const aliasCache = new Map<string, string>();
function aliasWords(alias: string): string {
  let w = aliasCache.get(alias);
  if (w === undefined) aliasCache.set(alias, w = words(alias));
  return w;
}
/** ` (?:…) ` over phrases normalised exactly like titles: `normalizeText` drops «ء», so «إنشاءات» is «انشاات». */
function phrasesRe(phrases: readonly string[]): RegExp {
  const alts = [...new Set(phrases.map(p => words(p).trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length).map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(` (?:${alts.join('|')}) `, 'u');
}
/** A matcher for `text` containing any of `phrases`, both sides normalised like job titles. */
export function phraseMatcher(phrases: readonly string[]): (text: string) => boolean {
  const re = phrasesRe(phrases);
  return text => re.test(words(text));
}
// Review Dec 17: an apply-to e-mail («sales@…»), a link or a @handle in a title names no role.
const CONTACTS = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+|(?:https?:\/\/|www\.)\S+|@[\p{L}\p{N}_.]+/giu;
/** The title without e-mail addresses, links and @handles (they name a mailbox, not the job). */
export const stripContacts = (title: string) => title.replace(CONTACTS, ' ');
const titleWords = (title: string) => words(stripContacts(title));

const NON_ENGINEER_WORDS = ['technician', 'technicians', 'foreman', 'foremen', 'operator', 'operators', 'draftsman',
  'draftsmen', 'draughtsman', 'draughtsmen', 'فني', 'فنيين', 'فنيون', 'فورمان', 'مشغل', 'مشغلين', 'رسام', 'رسامين'];
const NON_ENGINEER = phrasesRe(NON_ENGINEER_WORDS);
// Drivers, workers and technicians are not served (#111): a function or tech role reaches such a title only through
// an alias that itself names the trade («IT Technician», «Data Entry Operator», «فني كمبيوتر»).
const BLUE_COLLAR = phrasesRe([...NON_ENGINEER_WORDS, 'driver', 'drivers', 'سائق', 'سائقين', 'سواق', 'سواقين',
  'worker', 'workers', 'عامل', 'عمال', 'labor', 'labour', 'laborer', 'labourer', 'laborers', 'labourers',
  'helper', 'helpers', 'loader', 'loaders', 'forklift']);
// …but a licence requirement or labour law is not a trade («Sales Rep – Driver's License Required», «HR – Labor Relations»).
const NOT_A_TRADE = phrasesRe(['driver license', 'drivers license', 'driver s license', 'driving license', 'driving licence',
  'driver licence', 'رخصه قياده', 'رخصه سواقه', 'رخصه قيادة', 'labor relations', 'labour relations', 'labor law', 'labour law',
  'labor laws', 'labour laws', 'labor office', 'labour office', 'قانون العمل', 'مكتب العمل', 'علاقات العمل', 'شوون العمال']);
// «أمن وسلامة», «أمن معلومات», «الأمن الغذائي» and «الأمن الصناعي» are other professions; a phone or computer technician is no machine mechanic.
const NOT_A_GUARD = phrasesRe(['صناعي', 'الصناعي', 'معلومات', 'المعلومات', 'سيبراني', 'السيبراني', 'غذائي', 'الغذائي', 'الغذاء', 'سلامه', 'السلامه', 'والسلامه', 'وسلامه', 'سلامه وصحه', 'information', 'cyber', 'food', 'network', 'data']);
const NOT_A_MECHANIC = phrasesRe(['موبايل', 'موبايلات', 'لابتوب', 'لاب توب', 'كمبيوتر', 'حاسب', 'طبيه', 'الطبيه', 'اسنان', 'شبكات', 'طابعات', 'كاميرات', 'medical', 'mobile', 'laptop', 'computer', 'network', 'it']);
// Occupation first: «Accountant – SAP FICO» is an accountant and «Technical Sales Engineer – Network Security» a
// sales engineer, not tech roles; «مهندس دعم فني كهرباء» is an electrical engineer, not IT support.
const ACCOUNTANT = phrasesRe(['accountant', 'accountants', 'accounting', 'محاسب', 'محاسبه', 'محاسبين', 'financial analyst',
  'financial analysts', 'finance analyst', 'محلل مالي']);
const DEVELOPER = phrasesRe(['developer', 'developers', 'programmer', 'programmers', 'مبرمج', 'مطور', 'software engineer',
  'software engineers', 'مهندس برمجيات']);
const ENGINEERING_SALES = phrasesRe(['sales engineer', 'sales engineers', 'technical sales', 'مهندس مبيعات']);
const DISCIPLINE = phrasesRe(['electrical', 'mechanical', 'civil', 'mep', 'hvac', 'كهرباء', 'ميكانيكا', 'مدني', 'معماري']);
// 7-ب: a project/product manager in IT is tech_pm; one on a construction/engineering/real-estate project is an
// engineering title neither tech nor the admin track claims (it stays unclassified, as before Dec 17). Lower-case
// «it» is a pronoun («Send it to HR»), so only the upper-case token counts.
const PROJECT_STRONG_IT = phrasesRe(['software', 'digital', 'web', 'app', 'apps', 'mobile', 'saas', 'erp', 'data', 'ai',
  'cloud', 'ecommerce', 'e commerce', 'fintech', 'security', 'cyber', 'cybersecurity', 'network', 'networks', 'devops',
  'scrum', 'agile', 'technology', 'tech', 'برمجيات', 'تكنولوجيا', 'تقني', 'تقنيه', 'رقمي', 'رقميه']);
const UPPER_IT = /(?:^|[^\p{L}\p{N}])IT(?:[^\p{L}\p{N}]|$)/u;
// Prod titles, Dec 17: «Project Manager – Tailings» (mining) and «… Senior Project Manager — A leading Engineering
// Services Company» are engineering posts. Not «site»/«موقع»: «On-site» is a work arrangement, «موقع» also a website.
const PROJECT_SECTOR = phrasesRe(['engineering', 'هندسي', 'هندسيه', 'هندسه', 'mining', 'tailings', 'تعدين',
  'construction', 'contracting', 'contractor', 'contractors', 'civil', 'mep', 'electrical', 'mechanical', 'hvac',
  'plumbing', 'firefighting', 'fire fighting', 'fit out', 'fitout', 'finishing', 'finishes', 'interior', 'infrastructure',
  'building', 'buildings', 'real estate', 'telecom', 'telecoms', 'solar', 'energy', 'power', 'oil', 'gas', 'petroleum',
  'factory', 'plant', 'manufacturing', 'industrial', 'landscape', 'مقاولات', 'إنشاءات', 'انشاءات', 'إنشائية', 'انشائيه',
  'تشطيبات', 'مدني', 'كهرباء', 'ميكانيكا', 'عقارات', 'عقاري', 'مصنع']);
// «مدير حسابات العملاء» is a key-account manager; «محاسب حسابات العملاء» stays an accountant.
// Building work beats an IT word («Project Manager – Data Center Construction»); «site» is construction unless it is a
// work arrangement («On-site», «Off-site»).
const PROJECT_CONSTRUCTION = phrasesRe(['construction', 'contracting', 'contractor', 'contractors', 'civil', 'mep', 'fit out',
  'fitout', 'finishing', 'site', 'sites', 'مقاولات', 'إنشاءات', 'انشاءات', 'إنشائية', 'انشائيه', 'تشطيبات', 'مدني']);
const WORK_ARRANGEMENT = / (?:on|off) site | onsite | offsite /gu;
const KEY_ACCOUNT_HESABAT = phrasesRe(SANAD_ROLES.sales_key_account.aliases.filter(a => a.includes('حسابات')));
// «مدير حسابات العملاء والموردين» runs receivables AND payables: an accounting manager, not key accounts.
const SUPPLIER_ACCOUNTS = phrasesRe(['الموردين', 'موردين', 'والموردين', 'الدائنين', 'والدائنين', 'suppliers', 'vendors', 'payables']);
const DATA_WAREHOUSE = phrasesRe(['data warehouse', 'data warehousing']);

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
  const t = titleWords(title);
  if (NETWORK_MARKETING.test(t)) return null;
  // «مكتب فني» is an engineering function, not a technician word; «دعم فني» (technical support) is office work.
  const nonEngineer = NON_ENGINEER.test(t.replace(/ مكتب فني /gu, ' '));
  const blueCollar = BLUE_COLLAR.test(t.replace(/ (?:مكتب فني|دعم فني|الدعم الفني) /gu, ' ').replace(new RegExp(NOT_A_TRADE.source, 'gu'), ' '));
  const skipTech = (ACCOUNTANT.test(t) && !DEVELOPER.test(t)) || ENGINEERING_SALES.test(t);
  const skipTechSupport = DISCIPLINE.test(t);
  const strongIT = PROJECT_STRONG_IT.test(t) || UPPER_IT.test(stripContacts(title));
  const projectSector = (PROJECT_SECTOR.test(t) && !strongIT) || PROJECT_CONSTRUCTION.test(t.replace(WORK_ARRANGEMENT, ' '));
  const keyAccount = KEY_ACCOUNT_HESABAT.test(t) && !SUPPLIER_ACCOUNTS.test(t);
  const itArchitect = / (?:software|solution|solutions|cloud|data|enterprise|it|system|systems|security|network|technical(?! office)|application|integration|infrastructure|devops|salesforce|aws|azure|java|net|sap|erp|crm|platform|backend|frontend|ai|ml) /u.test(t)
    && !/ (?:architectural|building|buildings|landscape|interior|urban|revit|autocad|design studio|معماري) /u.test(t);
  const engineer = / (?:engineers?|eng|مهندس|مهندسه|مهندسين|مهندسون) /u.test(t)
    || (!itArchitect && t.includes(' architect '));
  // Not bare «site»/«موقع»: «Site Accountant - Civil Works» and «محاسب موقع» are accounting titles.
  const engineeringSignal = engineer || / (?:technical office|مكتب فني|tenders?|tendering|مناقصات|quantity surveyor|quantity surveying|حصر كميات) /u.test(t);
  const agency = RECRUITMENT_AGENCY.test(t);
  const trade = t.replace(new RegExp(NOT_A_TRADE.source, 'gu'), ' ');
  const shortTitle = trade.trim().split(' ').length <= 8;
  const matches = (id: SanadRoleId, sectorWords: boolean) => SANAD_ROLES[id].aliases.some((a) => {
    const track = SANAD_ROLES[id].track;
    // Whoever repairs the machines or runs the factory does not work on them; «غزل البنات» is a sweet.
    if ((id === 'trd_sewing' || id === 'trd_weaving') && / (?:صيانه|ميكانيكي|ميكانيكا|مدير|غزل (?:ال)?بنات|maintenance|mechanic|manager|tailor made) /u.test(t)) return false;
    if (WORKER_TRACKS.has(track)) return !engineer && trade.includes(aliasWords(a)) && (shortTitle || !SHORT_TITLE_ONLY.has(aliasWords(a).trim()));
    if (engineer && FUNCTION_TRACKS.has(track) && !ENGINEER_WORD.test(aliasWords(a))) return false;
    if (blueCollar && (FUNCTION_TRACKS.has(track) || track === 'tech') && !BLUE_COLLAR.test(aliasWords(a))) return false;
    if (agency && id.startsWith('hr_')) return false;
    if ((id === 'adm_project' || id === 'tech_pm') && projectSector) return false;
    if (id === 'scm_warehouse' && DATA_WAREHOUSE.test(t)) return false;
    // «Cloud Architect - Building Design Studio» is a building architect: an IT architect alias needs an IT context.
    if (SANAD_ROLES[id].track === 'tech' && !itArchitect && / architect /u.test(aliasWords(a))) return false;
    // «Senior Financial and Business Analyst» is a finance title.
    if (id === 'tech_data' && a === 'business analyst' && / (?:financial|finance|مالي|ماليه) /u.test(t)) return false;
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
    return t.includes(` ${aliasWords(a).trim()} `);
  });
  for (const id of CLASSIFY_ORDER) {
    if (nonEngineer && !engineer && NEW_SPECIALTY_IDS.includes(id)) continue;
    const track = SANAD_ROLES[id].track;
    // «سائق كلارك (كهرباء)» drives an electric forklift.
    if (track === 'engineering' && !engineer && DRIVER_WORD.test(trade)) continue;
    if (id === 'hsp_cashier' && ACCOUNTANT.test(t) || track === 'security' && NOT_A_GUARD.test(t) || id === 'trd_mechanic' && NOT_A_MECHANIC.test(t)) continue;
    if ((skipTech && track === 'tech') || (skipTechSupport && id === 'tech_support') || (keyAccount && track === 'accounting')) continue;
    if (!matches(id, false)) continue;
    if (id === 'adm_project' && strongIT && !skipTech) return 'tech_pm';
    return (id === 'eng_site' || id === 'eng_project') && TELECOM_SITE_WORDS.test(t) ? 'eng_telecom' : id;
  }
  if (nonEngineer && !engineer) return null;
  for (const id of NEW_SPECIALTY_IDS) if (matches(id, true)) return id;
  return null;
}

// Telegram titles join a post's first lines («Hiring Now – Telecom Site Engineer — 📍 Location: Cairo — Requirements:»).
const HIRING_PREFIX_SEPARATED = /^(?:we\s*['’]?\s*(?:are|re)\s+hiring|now\s+hiring|hiring\s+now|urgent(?:ly)?\s+hiring|hiring|job\s+(?:opening|vacancy)|vacancy)\s*[:\-–—|!]+\s*/iu;
const HIRING_PREFIX_BARE = /^(?:we\s*['’]?\s*(?:are|re)\s+hiring|now\s+hiring|hiring\s+now)\s+/iu;
// Campaign 2026-12-22: «ABC Company is hiring | Accountant», «IMMEDIATE HIRING | X», «#Hiring X», «**X**», «📍 X».
const HIRING_PREFIX_NAMED = /^(?:[^|:–—]{2,40}?\s+(?:is|are)\s+(?:now\s+|currently\s+)?hiring|(?:immediate|urgent)\s+(?:hiring|vacancy|requirement)|(?:job\s+)?(?:position|title)|المسمى الوظيفي|الوظيفة|اسم الوظيفة)\s*[:\-–—|!]+\s*/iu;
/** «وظائف اسيوط - مطلوب كاشير»: a board's own heading before the job. */
const BOARD_PREFIX = /^(?:وظائف|وظايف)(?: \p{L}+){1,4} [-–] (?=مطلوب|وظيفة|وظيفه)/u;
const TITLE_MARKS = /^[\s*_~#>•▪◾🔹🔸\-–—|:!.\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D\u20E3]+|[\s*_~#>\-–—|:!.\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D\u20E3]+$/gu;
const SENTENCE_START_RE = /^[^\p{L}\p{N}]*(?:we(?:\s*['’]\s*|\s+a)re |are you |mastery of |proficiency in |your (?:creativity|career|next|dream|new) |if you(?:\s*['’]\s*re)? |do you |don['’]t )/iu;
const WEAK_START_RE = /^[^\p{L}\p{N}]*(?:looking for |join our |join us )/iu;
const SENTENCE_SHAPE_RE = /(?: to join | our (?:growing |amazing |dynamic )?team|\.\s*$)/iu;
/** Working languages Sanad has no skill for: nobody here can say they have one. */
export const RARE_LANGUAGE_RE = /\b(?:greek|polish|hebrew|korean|mandarin|hindi|urdu|czech|swedish|danish|norwegian|finnish|romanian|hungarian|persian|farsi)\b/iu;
/** A vacancy held for people with disabilities; Sanad never asks about that, so it cannot offer one. */
export const isReservedPost = phraseMatcher(['disability hiring', 'people with disabilities', 'ذوي الهمم', 'ذوي الاحتياجات']);
/** A channel's daily round-up («تجميع وظايف اليوم …») is many posts, not one vacancy. */
export const isJobDigest = phraseMatcher(['تجميع وظايف', 'تجميع وظائف', 'تجميعة وظايف', 'تجميعة وظائف',
  'تجميع الوظايف', 'تجميع الوظائف', 'تجميعة الوظايف', 'تجميعة الوظائف']);
/** A sentence from the post body carried into the title field by a source. */
export function titleIsSentence(title: string): boolean {
  const t = `${title.trim()} `;
  return SENTENCE_START_RE.test(t) || (WEAK_START_RE.test(t) && SENTENCE_SHAPE_RE.test(` ${t}`));
}
/** The title a customer sees: the joined line that names a served role, without a hiring prefix (final test, Dec 16).
 * Display only; stored titles, role classification and dedup keys keep the raw title. */
export function displayJobTitle(title: string): string {
  // NFKC: posts copied with decorative letters («𝗣𝗼𝘀𝗶𝘁𝗶𝗼𝗻») read as plain ones.
  const parts = title.normalize('NFKC').split(' — ').map(p => p.replace(/\*\*|__/gu, '').replace(TITLE_MARKS, '')
    .replace(BOARD_PREFIX, '').replace(HIRING_PREFIX_SEPARATED, '').replace(HIRING_PREFIX_BARE, '').replace(HIRING_PREFIX_NAMED, '')
    .replace(TITLE_MARKS, '').trim()).filter(Boolean);
  if (!parts.length) return title.trim();
  // A body sentence can name the role too («Mastery of professional graphic design»): the title line wins over it.
  return parts.find(p => classifyRole(p) !== null && !titleIsSentence(p))
    ?? parts.find(p => classifyRole(p) !== null) ?? parts.find(p => !titleIsSentence(p)) ?? parts[0];
}

/**
 * The title names this role (one of its aliases appears) yet the current classifier does not choose it: a veto such as
 * an IT «Software Architect», not an unreadable title (review S2#7).
 */
export function classifierRejects(title: string, id: SanadRoleId): boolean {
  // The raw title on purpose: a stored role an apply-to address once produced («sales@…») must be vetoed now.
  const t = words(title);
  return SANAD_ROLES[id].aliases.some(a => t.includes(` ${aliasWords(a).trim()} `)) && classifyRole(title) !== id;
}

// ── Cities a search may target ───────────────────────────────────────────────

export const SANAD_SEARCH_CITY_IDS = ['greater_cairo', 'alexandria'] as const;
export type SanadSearchCityId = (typeof SANAD_SEARCH_CITY_IDS)[number];
const CITY_QUERY: Record<SanadSearchCityId, string> = { greater_cairo: 'Cairo', alexandria: 'Alexandria' };
const CITY_QUERY_AR: Record<SanadSearchCityId, string> = { greater_cairo: 'القاهرة', alexandria: 'الإسكندرية' };

/** Towns searched for any job at all (#159): Google's index holds their local ads (cashier, delivery, factory, hotel), and no other source does. */
const AREA_QUERY_AR = {
  alexandria: 'الإسكندرية', mansoura: 'المنصورة', tanta: 'طنطا', mahalla: 'المحلة الكبرى', zagazig: 'الزقازيق', tenth_of_ramadan: 'العاشر من رمضان', damanhour: 'دمنهور',
  shebin_el_kom: 'شبين الكوم', sadat_city: 'مدينة السادات', banha: 'بنها', obour: 'مدينة العبور', kafr_el_sheikh: 'كفر الشيخ', damietta: 'دمياط', borg_el_arab: 'برج العرب',
  port_said: 'بورسعيد', ismailia: 'الإسماعيلية', suez: 'السويس', fayoum: 'الفيوم', beni_suef: 'بني سويف', minya: 'المنيا', assiut: 'أسيوط', sohag: 'سوهاج', qena: 'قنا',
  luxor: 'الأقصر', aswan: 'أسوان', hurghada: 'الغردقة', sharm: 'شرم الشيخ', matrouh: 'مرسى مطروح',
} as const;
export type SanadSearchAreaId = keyof typeof AREA_QUERY_AR;
export const ANY_JOB = 'any_job';
export type SanadSearch = { roleId: SanadRoleId; cityId: SanadSearchCityId } | { roleId: typeof ANY_JOB; cityId: SanadSearchAreaId };
/** Half the towns a day, so each is read every second day with a window that misses nothing in between. */
export function areaSeed(day: number): SanadSearch[] {
  return (Object.keys(AREA_QUERY_AR) as SanadSearchAreaId[]).filter((_, i) => i % 2 === Math.abs(day) % 2).map(cityId => ({ roleId: ANY_JOB, cityId }));
}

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
  const area = roleId === ANY_JOB;
  if (area && !Object.hasOwn(AREA_QUERY_AR, cityId)) throw new Error(`unknown area: ${cityId}`);
  if (!area && !(SANAD_ROLE_IDS as readonly string[]).includes(roleId)) throw new Error(`unknown roleId: ${roleId}`);
  if (!area && !(SANAD_SEARCH_CITY_IDS as readonly string[]).includes(cityId)) throw new Error(`unknown cityId: ${cityId}`);
  if (!['today', '3days', 'week'].includes(window)) throw new Error(`unknown window: ${window}`);
  if (!Number.isInteger(pages) || pages < 1 || pages > 3) throw new Error(`pages out of range: ${pages}`);
  if (area) return { query: `وظائف في ${AREA_QUERY_AR[cityId as SanadSearchAreaId]}`, country: 'eg', date_posted: window as SanadSearchWindow, num_pages: pages };
  const role = SANAD_ROLES[roleId as SanadRoleId];
  return {
    query: role.queryAr ? `وظائف ${role.queryAr} في ${CITY_QUERY_AR[cityId as SanadSearchCityId]}` : `${role.queryEn} jobs in ${CITY_QUERY[cityId as SanadSearchCityId]}`,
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

/** Phase B seed (review V5, extended in Phase M): fifteen roles in Cairo, and the most asked for in Alexandria. The other eleven Alexandria searches
 * paid for the towns (#159): the run used to stop halfway down the list, and Wuzzuf and Bayt cover these roles for the whole country. */
export const PHASE_B_SEED: readonly { roleId: SanadRoleId; cityId: SanadSearchCityId }[] = [
  ...JSEARCH_SEED_ROLE_IDS.map(roleId => ({ roleId, cityId: 'greater_cairo' as const })),
  ...(['acc_general', 'eng_civil', 'eng_mechanical', 'eng_electrical'] as const).map(roleId => ({ roleId, cityId: 'alexandria' as const })),
];

/** #146: the worker fields' own daily searches, in a run of their own (the core run has no time left for them). One Arabic search returns ten posts;
 * Alexandria only for the fields most asked for. 21 a day next to the core 19 and the 14 towns stays inside the providers' monthly quota. */
export const WORKER_SEED: readonly { roleId: SanadRoleId; cityId: SanadSearchCityId }[] = [
  ...(['sec_guard', 'drv_driver', 'trd_production', 'hsp_chef', 'hsp_waiter', 'srv_cleaner', 'trd_electrician', 'trd_mechanic', 'drv_delivery', 'hsp_cashier', 'srv_office_boy', 'scm_worker',
    'trd_hvac', 'trd_sewing', 'trd_weaving'] as const).map(roleId => ({ roleId, cityId: 'greater_cairo' as const })),
  ...(['sec_guard', 'drv_driver', 'trd_production', 'hsp_chef', 'srv_cleaner', 'trd_mechanic', 'trd_sewing'] as const).map(roleId => ({ roleId, cityId: 'alexandria' as const })),
];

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
// «خبرة سنة – السن من 18 إلى 35 سنة»: the number after the age word is the age.
const EXP_BEFORE_RE = new RegExp(`(?:خبره|خبرات|experience|exp)(?:(?!السن|العمر|\\bage\\b)[^\\d]){0,25}?${RANGE}\\s*${YEAR_UNIT}`, 'u');
const EXP_AFTER_RE = new RegExp(`${RANGE}\\s*${YEAR_UNIT}\\s*(?:of\\s+)?(?:experience|exp|خبره|من الخبره)`, 'u');
const ONE_OR_TWO_YEARS_RE = /(?:خبره|experience)[^\d]{0,15}(?:سنتين|سنتان|عامين|two years)|(?:سنتين|two years) (?:خبره|of experience|experience)|خبره (?:لا تقل عن )?(?:سنه|عام)(?!\p{L})/u;

/**
 * Seniority from the parser's minYears when known, else from the text: explicit fresh-graduate wording,
 * then experience-anchored years, then plain words. Anything unclear is `unspecified` — never guessed.
 */
export function extractSeniority(text: string | null | undefined, minYears?: number | null): SanadSeniority {
  if (typeof minYears === 'number' && Number.isFinite(minYears) && minYears >= 0) return seniorityFromYears(minYears);
  if (!text) return 'unspecified';
  const t = normalizeText(text);
  if (/fresh grad|fresh graduate|حديث التخرج|حديثي التخرج|حديثي تخرج|no experience|بدون خبره|لا يشترط خبره/.test(t)) return 'fresh_grad';
  if (ONE_OR_TWO_YEARS_RE.test(t)) return 'junior_1_3';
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
