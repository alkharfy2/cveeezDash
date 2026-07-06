/**
 * Client Profile + Industry Detection
 * Categorizes the client to tailor AI tone, language, and pricing emphasis.
 */

export type ClientProfile = 'student' | 'fresh_grad' | 'experienced' | 'executive' | 'freelancer' | 'business_owner' | 'unknown';
export type Industry =
  | 'IT'
  | 'Healthcare'
  | 'Education'
  | 'Sales'
  | 'Finance'
  | 'Engineering'
  | 'Marketing'
  | 'Hospitality'
  | 'Legal'
  | 'Other';

const PROFILE_KEYWORDS: Record<ClientProfile, string[]> = {
  student: ['طالب', 'طالبة', 'كلية', 'جامعة', 'بدرس', 'سنة تالتة', 'سنة رابعة', 'student'],
  fresh_grad: ['متخرج', 'متخرجة', 'لسه متخرج', 'حديث التخرج', 'fresh', 'graduate', 'تخرجت من شهر'],
  executive: ['مدير', 'CEO', 'رئيس قسم', 'manager', 'director', 'head of', 'executive', 'مدير عام', 'مدير تنفيذي'],
  freelancer: ['freelance', 'فريلانس', 'مستقل', 'دواوين', 'بشتغل لحالي', 'independent contractor'],
  business_owner: ['صاحب شركة', 'شركتي', 'شركتنا', 'مؤسستي', 'صفحة شركة', 'عندي شركة', 'عندي مؤسسة', 'البراند بتاعي', 'البيزنس بتاعي', 'صاحب مكتب'],
  experienced: ['خبرة 5', 'خبرة 7', 'خبرة 10', 'سنة خبرة', 'سنين خبرة', 'experienced'],
  unknown: [],
};

const INDUSTRY_KEYWORDS: Record<Industry, string[]> = {
  IT: ['برمجة', 'developer', 'programmer', 'مبرمج', 'IT', 'tech', 'data', 'software', 'devops', 'cyber', 'network', 'سيستم', 'ويب', 'web', 'mobile dev', 'react', 'python', 'java', 'aws'],
  Healthcare: ['طبيب', 'صيدلي', 'تمريض', 'دكتور', 'doctor', 'pharmacist', 'nurse', 'medical', 'مستشفى', 'صيدلية', 'صحة', 'طب'],
  Education: ['معلم', 'مدرس', 'مدرسة', 'teacher', 'مدرس', 'education', 'tutor', 'professor', 'محاضر'],
  Sales: ['مبيعات', 'sales', 'مندوب', 'representative', 'account manager', 'business development'],
  Finance: ['محاسب', 'accountant', 'finance', 'banking', 'بنك', 'محاسبة', 'مالي', 'audit', 'تدقيق'],
  Engineering: ['مهندس', 'engineer', 'civil', 'mechanical', 'electrical', 'هندسة', 'architect', 'معماري'],
  Marketing: ['marketing', 'تسويق', 'social media', 'digital', 'seo', 'content', 'ads'],
  Hospitality: ['hotel', 'فندق', 'مطعم', 'restaurant', 'tourism', 'سياحة', 'استقبال', 'reception'],
  Legal: ['محامي', 'قانون', 'lawyer', 'legal', 'قضاء'],
  Other: [],
};

export interface ProfileDetection {
  profile: ClientProfile;
  industry: Industry;
  confidence: number; // 0-1
}

export function detectClientProfile(conversationText: string, jobTitle?: string): ProfileDetection {
  const text = `${conversationText} ${jobTitle || ''}`.toLowerCase();

  // Profile detection
  let bestProfile: ClientProfile = 'unknown';
  let bestProfileScore = 0;
  for (const [profile, keywords] of Object.entries(PROFILE_KEYWORDS) as [ClientProfile, string[]][]) {
    if (profile === 'unknown') continue;
    const matches = keywords.filter((kw) => text.includes(kw.toLowerCase())).length;
    if (matches > bestProfileScore) {
      bestProfileScore = matches;
      bestProfile = profile;
    }
  }

  // Industry detection
  let bestIndustry: Industry = 'Other';
  let bestIndustryScore = 0;
  for (const [industry, keywords] of Object.entries(INDUSTRY_KEYWORDS) as [Industry, string[]][]) {
    if (industry === 'Other') continue;
    const matches = keywords.filter((kw) => text.includes(kw.toLowerCase())).length;
    if (matches > bestIndustryScore) {
      bestIndustryScore = matches;
      bestIndustry = industry;
    }
  }

  // If experienced/executive but young years mentioned → likely fresh_grad
  if (bestProfile === 'unknown' && bestProfileScore === 0) {
    bestProfile = 'experienced'; // safest default for adults
  }

  const confidence = Math.min(1, (bestProfileScore + bestIndustryScore) / 5);

  return { profile: bestProfile, industry: bestIndustry, confidence };
}

/**
 * Profile-specific guidance for the AI prompt.
 */
const PROFILE_GUIDANCE: Record<ClientProfile, string> = {
  student: 'العميل **طالب** — لغة عامية بسيطة، ابدأ بسيط (ATS أو باقة الانطلاق)، ركّز على "أول وظيفة" و"التدريب"، متضغطش بباقة كبيرة',
  fresh_grad: 'العميل **متخرج جديد** — قلقان إنه ميلاقيش أول شغل وميزانيته محدودة. طمّنه: "هنبرز مهاراتك ونحوّل خبرتك لإنجازات بأرقام". رشّح باقة الانطلاق أو ATS بسيط — متضغطش بباقة كبيرة',
  experienced: 'العميل **محترف بخبرة** — لغة مهنية، ركّز على تحويل خبرته لإنجازات بأرقام تعكس مستواه الحقيقي؛ الأنسب غالباً الباقة المتكاملة أو ATS + LinkedIn',
  executive: 'العميل **تنفيذي/مدير** — لغة مهنية راقية، ركّز على القيمة الاستراتيجية ("مستواك بقى أعلى من الـ CV بتاعك")؛ الأنسب الباقة البريميوم، ولو بيدوّر خليج → Gulf CV',
  freelancer: 'العميل **فريلانسر/كرييتيف** — شغله بصري: الـ CV لوحده مش كفاية، اعرض Portfolio + CV. ❗قبل أي سعر بورتفوليو اسأل الأول: "PDF تبعته للشركات ولا Landing Page برابط شخصي؟"',
  business_owner: 'العميل **صاحب شركة/كيان** — مش بيدوّر على شغل: بيبني حضور لشركته. اعرض LinkedIn Company Page + Company Landing Page (عرض Company Branding). "حضور شركتك الاحترافي أونلاين بيفرق في ثقة عملائك"',
  unknown: '',
};

const INDUSTRY_TIPS: Record<Industry, string> = {
  IT: 'مجال **IT/Tech** — اذكر GitHub portfolio، LinkedIn keywords، ATS متوافق مع تقنيات معينة',
  Healthcare: 'مجال **صحة/طب** — Certifications مهمة جدًا في الـ CV، Continuous Education',
  Education: 'مجال **تعليم** — اذكر التدريب التربوي، الشهادات التخصصية، Teaching philosophy',
  Sales: 'مجال **مبيعات** — Quantifiable results مهمة (نسب، أرقام)، CRM tools',
  Finance: 'مجال **مالي** — Certifications (CMA, CPA, CFA)، Excel + analytical tools',
  Engineering: 'مجال **هندسة** — Projects portfolio، Software tools (AutoCAD, Revit, إلخ)',
  Marketing: 'مجال **تسويق** — Campaigns results، Tools (Meta Ads, Google Analytics)، KPIs',
  Hospitality: 'مجال **ضيافة** — Languages spoken، Customer service awards، Soft skills',
  Legal: 'مجال **قانون** — Practice areas، Bar admission، Notable cases',
  Other: '',
};

export function formatProfileForPrompt(detection: ProfileDetection): string {
  const profileGuide = PROFILE_GUIDANCE[detection.profile] || '';
  const industryTip = INDUSTRY_TIPS[detection.industry] || '';
  if (!profileGuide && !industryTip) return '';
  return `═══ تصنيف العميل (تحاكِ نبرته وأمثلته) ═══\n${profileGuide}\n${industryTip}\n═══════════════════════════════════════════════════════════`;
}
