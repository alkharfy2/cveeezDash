import type { Governorate, Metro } from '../jobs/places';
import type { SanadRoleId } from '../jobs/roles';
import { SANAD_CERTIFICATE_IDS, SANAD_SKILL_IDS, type SanadCertificateId, type SanadSkillId } from '../jobs/vocab';
import { postGender } from './post-identity';
import type { MatchResult, Question, RequirementCheck, SanadMatchJob, SanadMatchProfile } from './types';

export const ROLE_LABEL_AR: Record<SanadRoleId, string> = {
  acc_general: 'محاسب', acc_cost: 'محاسب تكاليف', acc_audit: 'مراجع حسابات',
  acc_tax: 'محاسب ضرائب', acc_ap_ar: 'محاسب موردين وعملاء', acc_treasury: 'محاسب خزينة',
  acc_payroll: 'محاسب مرتبات', acc_inventory: 'محاسب مخازن', acc_financial_analyst: 'محلل مالي', acc_chief: 'رئيس حسابات',
  eng_civil: 'مهندس مدني', eng_architect: 'مهندس معماري', eng_mechanical: 'مهندس ميكانيكا',
  eng_electrical: 'مهندس كهربا', eng_site: 'مهندس موقع', eng_technical_office: 'مهندس مكتب فني', eng_sales: 'مهندس مبيعات',
  eng_mep: 'مهندس MEP', eng_planning: 'مهندس تخطيط', eng_qs: 'مهندس حصر كميات', eng_qaqc: 'مهندس جودة',
  eng_hse: 'مهندس سلامة وصحة مهنية', eng_maintenance: 'مهندس صيانة', eng_production: 'مهندس إنتاج', eng_project: 'مهندس مشروعات',
  eng_agri: 'مهندس زراعي', eng_telecom: 'مهندس اتصالات', eng_interior: 'مهندس ديكور وتشطيبات',
  eng_automation: 'مهندس ميكاترونكس وتحكم', eng_industrial: 'مهندس صناعي',
  sales_rep: 'مندوب مبيعات', sales_real_estate: 'مبيعات عقارات', sales_medical_rep: 'مندوب دعاية طبية',
  sales_key_account: 'مسؤول حسابات عملاء وتطوير أعمال', sales_retail: 'مبيعات معارض وتجزئة',
  sales_coordinator: 'منسق مبيعات', sales_manager: 'مدير أو مشرف مبيعات',
  cs_agent: 'خدمة عملاء وكول سنتر', cs_telesales: 'تيلي سيلز', cs_multilingual: 'خدمة عملاء بلغة أجنبية',
  cs_technical_support: 'دعم فني للعملاء', cs_team_leader: 'تيم ليدر أو مشرف خدمة عملاء',
  tech_software: 'مهندس برمجيات', tech_backend: 'مطور Backend', tech_frontend: 'مطور Frontend',
  tech_mobile: 'مطور تطبيقات موبايل', tech_qa: 'مختبر برمجيات (QA)', tech_devops: 'مهندس DevOps وCloud',
  tech_data: 'محلل بيانات', tech_ai: 'مهندس ذكاء اصطناعي', tech_support: 'دعم فني IT وشبكات',
  tech_security: 'أمن معلومات', tech_erp: 'استشاري ERP (Odoo/SAP)', tech_uiux: 'مصمم UI/UX',
  tech_pm: 'مدير مشروعات تقنية (Scrum/Product Owner)',
  mkt_general: 'أخصائي تسويق', mkt_digital: 'تسويق إلكتروني', mkt_social: 'سوشيال ميديا', mkt_content: 'كاتب محتوى',
  mkt_design: 'مصمم جرافيك', mkt_video: 'مونتير وموشن جرافيك',
  hr_specialist: 'أخصائي موارد بشرية', hr_recruiter: 'أخصائي توظيف', hr_manager: 'مدير موارد بشرية',
  adm_office: 'سكرتارية وأعمال إدارية', adm_reception: 'موظف استقبال', adm_data_entry: 'مدخل بيانات',
  adm_project: 'إدارة مشروعات ومنتجات',
  scm_procurement: 'مشتريات', scm_supply_chain: 'سلاسل إمداد', scm_logistics: 'لوجستيات وشحن', scm_warehouse: 'أمين مخزن ومخازن', scm_worker: 'عامل مخازن',
  sec_guard: 'فرد أمن', sec_cctv: 'مراقب كاميرات', sec_supervisor: 'مشرف أمن',
  drv_driver: 'سائق', drv_delivery: 'مندوب توصيل', drv_heavy: 'سائق كلارك ومعدات',
  hsp_waiter: 'ويتر وباريستا', hsp_chef: 'شيف وطباخ', hsp_cashier: 'كاشير', hsp_housekeeping: 'هاوس كيبنج واستيوارد',
  srv_cleaner: 'عامل نظافة', srv_office_boy: 'عامل بوفيه وأوفيس بوي',
  trd_production: 'عامل إنتاج وتعبئة', trd_operator: 'مشغل ماكينات', trd_electrician: 'فني كهرباء', trd_mechanic: 'فني صيانة وميكانيكا',
  trd_hvac: 'فني تكييف وتبريد', trd_quality: 'مراقب جودة', trd_plumber: 'سباك', trd_carpenter: 'نجار', trd_welder: 'لحام وحداد', trd_sewing: 'خياطة وملابس جاهزة', trd_weaving: 'غزل ونسيج',
};
export const GOVERNORATE_LABEL_AR: Record<Governorate, string> = {
  cairo: 'القاهرة', giza: 'الجيزة', qalyubia: 'القليوبية', alexandria: 'إسكندرية', sharqia: 'الشرقية',
  suez: 'السويس', ismailia: 'الإسماعيلية', port_said: 'بورسعيد', dakahlia: 'الدقهلية', gharbia: 'الغربية',
  monufia: 'المنوفية', beheira: 'البحيرة', red_sea: 'البحر الأحمر', south_sinai: 'جنوب سينا', damietta: 'دمياط',
  kafr_el_sheikh: 'كفر الشيخ', fayoum: 'الفيوم', beni_suef: 'بني سويف', minya: 'المنيا', assiut: 'أسيوط',
  sohag: 'سوهاج', qena: 'قنا', luxor: 'الأقصر', aswan: 'أسوان', matrouh: 'مطروح', new_valley: 'الوادي الجديد',
  north_sinai: 'شمال سينا',
};
/** One line for where a job is: the customer's own governorate first when the post lists several. */
export function placeLabelAr(place: SanadMatchJob['place'], own?: Governorate | null): string | null {
  if (place.governorate !== null) return GOVERNORATE_LABEL_AR[place.governorate];
  if (place.metro !== null) return METRO_LABEL_AR[place.metro];
  const list = place.governorates ?? [];
  if (!list.length) return null;
  const first = own && list.includes(own) ? own : list[0];
  return list.length === 2 ? `${GOVERNORATE_LABEL_AR[first]} و${GOVERNORATE_LABEL_AR[list.find(id => id !== first)!]}` : `${GOVERNORATE_LABEL_AR[first]} ومحافظات تانية`;
}
export const METRO_LABEL_AR: Record<Metro, string> = { greater_cairo: 'القاهرة الكبرى', alexandria: 'إسكندرية' };
export const SKILL_LABEL: Record<SanadSkillId, string> = {
  odoo: 'Odoo', sap: 'SAP', oracle: 'Oracle', ms_dynamics: 'Microsoft Dynamics', quickbooks: 'QuickBooks',
  excel: 'Excel', power_bi: 'Power BI', ifrs: 'IFRS', eas: 'معايير المحاسبة المصرية', tax: 'الضرائب',
  vat: 'القيمة المضافة', e_invoicing: 'الفاتورة الإلكترونية', payroll: 'المرتبات', inventory: 'المخازن',
  autocad: 'AutoCAD', revit: 'Revit', etabs: 'ETABS', sap2000: 'SAP2000', csi_safe: 'SAFE', staad: 'STAAD',
  tekla: 'Tekla', civil3d: 'Civil 3D', primavera: 'Primavera', ms_project: 'MS Project', sketchup: 'SketchUp',
  '3ds_max': '3ds Max', lumion: 'Lumion', navisworks: 'Navisworks', bim: 'BIM', carrier_hap: 'HAP',
  dialux: 'DIALux', solidworks: 'SolidWorks', hvac: 'التكييف (HVAC)', fire_fighting: 'مكافحة الحريق', plc: 'PLC',
  lang_english: 'الإنجليزية', lang_german: 'الألمانية', lang_french: 'الفرنسية', lang_italian: 'الإيطالية',
  lang_spanish: 'الإسبانية', lang_turkish: 'التركية', lang_russian: 'الروسية', lang_portuguese: 'البرتغالية',
  lang_dutch: 'الهولندية', lang_japanese: 'اليابانية', lang_chinese: 'الصينية',
  java: 'Java', python: 'Python', php: 'PHP', dotnet: '.NET', nodejs: 'Node.js', react: 'React', angular: 'Angular',
  vue: 'Vue', flutter: 'Flutter', kotlin: 'Kotlin', swift: 'Swift', golang: 'Go', ruby: 'Ruby',
};
export const CERTIFICATE_LABEL_AR: Record<SanadCertificateId, string> = {
  cma: 'CMA', cpa: 'CPA', acca: 'ACCA', cia: 'CIA', cfa: 'CFA', dipifr: 'DipIFR', pmp: 'PMP', leed: 'LEED',
  eng_syndicate: 'عضوية نقابة المهندسين', driving_license: 'رخصة قيادة', own_car: 'عربية خاصة',
};

export function formatYearsAr(n: number): string {
  // Match the CV extractor's half-year precision without overstating a partial year.
  const years = Math.floor(n);
  const half = n - years >= 0.5;
  if (years < 1) return half ? '6 شهور' : 'أقل من سنة';
  const whole = years === 1 ? 'سنة' : years === 2 ? 'سنتين' : `${years} ${years <= 10 ? 'سنين' : 'سنة'}`;
  return half ? `${whole} ونص` : whole;
}

export function matchReasonsAr(r: MatchResult, profile: SanadMatchProfile, max = 3): string[] {
  if (r.score === null) return [];
  const reasons: string[] = [];
  const component = (id: string) => r.score!.components.find((c) => c.id === id);
  const { job } = r;
  const role = component('role');
  if (job.roleId !== null && (role?.code === 'role_primary' || role?.code === 'role_secondary')) {
    reasons.push(`${role.code === 'role_primary' ? 'نفس تخصصك' : 'قريبة من تخصصك'}: ${ROLE_LABEL_AR[job.roleId]}`);
  }
  const experience = component('experience');
  if (experience?.code === 'in_range' && profile.years !== null && job.requirements !== null) {
    const { minYears: min, maxYears: upper } = job.requirements;
    const range = min !== null && min > 0 && upper !== null ? `${min}–${upper} ${upper <= 10 ? 'سنين' : 'سنة'}`
      : min !== null && min > 0 ? `${min}+ ${min <= 10 ? 'سنين' : 'سنة'}`
      : upper !== null ? `لحد ${formatYearsAr(upper)}` : null;
    if (range !== null) reasons.push(`خبرتك ${formatYearsAr(profile.years)} والمطلوب ${range}`);
  } else if (experience?.code === 'band_match') reasons.push('مناسبة لمستوى خبرتك');

  const matchedLabels = [
    ...SANAD_SKILL_IDS.filter((id) => job.skills.includes(id) && profile.skills.includes(id)).map((id) => SKILL_LABEL[id]),
    ...SANAD_CERTIFICATE_IDS.filter((id) => job.requirements?.preferredCertificates.includes(id)
      && profile.certificates.includes(id)).map((id) => CERTIFICATE_LABEL_AR[id]),
  ];
  if (matchedLabels.length > 0) reasons.push(`طالبين ${matchedLabels.slice(0, 3).join('، ')} وده عندك`);
  const home = job.place.governorate ?? (job.place.governorates?.length ? profile.city.governorate : null);
  if (component('location')?.code === 'same_governorate' && home !== null) {
    reasons.push(`في ${GOVERNORATE_LABEL_AR[home]}`);
  } else if (component('location')?.code === 'same_metro' && job.place.metro !== null) {
    reasons.push(`في ${METRO_LABEL_AR[job.place.metro]}${job.place.governorate === null ? '' : ` (${GOVERNORATE_LABEL_AR[job.place.governorate]})`}`);
  }
  return reasons.slice(0, Math.max(0, Math.floor(max)));
}

function certificateLabels(ids: readonly string[]): string {
  return SANAD_CERTIFICATE_IDS.filter((id) => ids.includes(id)).map((id) => CERTIFICATE_LABEL_AR[id]).join(' أو ');
}

export function exclusionReasonAr(check: RequirementCheck, job: SanadMatchJob): string | null {
  if (check.status !== 'fail') return null;
  const req = job.requirements;
  switch (check.code) {
    case 'job_closed': case 'job_expired': return 'الإعلان قديم أو اتقفل';
    case 'role_mismatch': return 'مش في تخصصك';
    case 'role_unclassified': return 'مش من التخصصات اللي بنخدمها';
    case 'specialization_missing': return `طالبين ${job.specializations.map((id) => SKILL_LABEL[id]).join(' أو ')}`;
    case 'location_abroad': return 'الشغل برّه مصر';
    case 'location_conflict': return 'مكان الشغل مش واضح';
    case 'title_is_sentence': return 'عنوان الإعلان مش واضح';
    case 'reserved_post': return 'مخصصة لذوي الهمم';
    case 'language_not_covered': return 'محتاجة لغة مش متاحة عندنا';
    case 'internship_for_experienced': return 'تدريب لحديثي التخرج';
    case 'junior_for_experienced': return 'وظيفة لخبرة أقل من خبرتك';
    case 'other_area': return 'الشغل بعيد عن منطقتك';
    case 'residency_mismatch': {
      const residency = req?.residency;
      const label = residency?.governorate ? GOVERNORATE_LABEL_AR[residency.governorate]
        : residency?.metro ? METRO_LABEL_AR[residency.metro] : residency?.text ?? '';
      return `طالبين سكان ${label}`;
    }
    case 'gender_mismatch': return postGender(job) === 'female' ? 'طالبين بنات بس' : 'طالبين ذكور بس';
    case 'military_not_done': return 'طالبين موقف تجنيد منتهي (أدّى الخدمة أو معفي)';
    case 'nationality_mismatch': return 'طالبين جنسية معيّنة';
    case 'experience_below_min': return `طالبين خبرة ${formatYearsAr(req?.minYears ?? 0)} على الأقل`;
    case 'experience_above_max': return `طالبين خبرة لحد ${formatYearsAr(req?.maxYears ?? 0)}`;
    case 'certificate_missing': {
      const ids = Array.isArray(check.detail?.ids) ? check.detail.ids.filter((id): id is string => typeof id === 'string')
        : check.question?.text?.split('|') ?? req?.certificates[0]?.anyOf ?? [];
      return `طالبين ${certificateLabels(ids)}`;
    }
    case 'other_unmet': return `طالبين: ${check.detail?.text ?? check.question?.text ?? req?.other[0]?.text ?? ''}`;
    case 'current_employer': return 'دي شركتك الحالية';
    case 'excluded_employer': return 'شركة طلبت متقدّمش فيها';
    default: return null;
  }
}

export function questionAr(q: Question): string {
  switch (q.key) {
    case 'years': return 'حضرتك خبرتك كام سنة في المجال؟';
    case 'city': return 'حضرتك عايز تشتغل في أنهي مدينة؟';
    case 'gender': return 'ممكن أعرف حضرتك أستاذ ولا أستاذة؟';
    case 'military_status': return 'موقفك من التجنيد إيه؟\n1️⃣ أدّيت الخدمة\n2️⃣ معفي\n3️⃣ إعفاء مؤقت\n4️⃣ مؤجل\n5️⃣ مش منطبق عليّا';
    case 'nationality': return 'حضرتك جنسيتك إيه؟';
    default:
      if (q.key.startsWith('certificate:')) return `معاك ${certificateLabels(q.key.slice('certificate:'.length).split('|'))}؟ 1 أيوه 2 لأ`;
      if (q.key.startsWith('req:')) return `الإعلان طالب «${q.text ?? ''}» — ينطبق عليك؟ 1 أيوه 2 لأ`;
      return q.text ?? '';
  }
}
