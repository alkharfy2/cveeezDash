/**
 * Single source of truth for OFFICIAL 2026 payment methods.
 * The AI (webhook/closing/copilot) and the instant-FAQ MUST use these exact
 * details — never invent account numbers. Update here only.
 */

/**
 * The payment METHODS only — no framing, no closing line.
 *
 * Split out because the closing sentence below ("ونبدأ شغل حضرتك فوراً") is
 * true for the human pipeline, where payment comes first, and false for the
 * WhatsApp funnel, where the client has ALREADY been shown their CV. Sending
 * them "we'll start working now" after they have seen the work reads as either
 * a lie or a mistake — so the funnel composes its own closing line around this.
 */
export const PAYMENT_METHODS_BLOCK = `💳 طرق الدفع المتاحة — اختر الأنسب ليك:

1) InstaPay
• رابط مباشر: https://ipn.eg/S/alkharfy/instapay/2VN0Ql
• اسم المستخدم: alkharfy@instapay
• رقم الهاتف: 01029010778
• صاحب الحساب: د/ خليفة محمد خليفة محمد

2) فودافون كاش
• 01065236963 (صاحب الحساب: عمرو خلف)
• أو 01029010778 (صاحب الحساب: د/ خليفة محمد خليفة محمد)

3) تحويل بنكي
• صاحب الحساب: د/ خليفة محمد خليفة محمد
• رقم الحساب: 8585001623208000018
• IBAN: EG340003085850016232080000180
• الفرع: جرجا الجديد

4) فيزا / ماستر كارد (داخل أو خارج مصر)
• صفحة سداد آمنة: https://checkouts.kashier.io/ar/paymentpage?ppLink=PP-3120277304,live`;

// Customer-facing payment instructions (sent as-is when a client wants to pay).
export const PAYMENT_BLOCK = `💳 طرق الدفع المتاحة — اختر الأنسب ليك:

1) InstaPay
• رابط مباشر: https://ipn.eg/S/alkharfy/instapay/2VN0Ql
• اسم المستخدم: alkharfy@instapay
• رقم الهاتف: 01029010778
• صاحب الحساب: د/ خليفة محمد خليفة محمد

2) فودافون كاش
• 01065236963 (صاحب الحساب: عمرو خلف)
• أو 01029010778 (صاحب الحساب: د/ خليفة محمد خليفة محمد)

3) تحويل بنكي
• صاحب الحساب: د/ خليفة محمد خليفة محمد
• رقم الحساب: 8585001623208000018
• IBAN: EG340003085850016232080000180
• الفرع: جرجا الجديد

4) فيزا / ماستر كارد (داخل أو خارج مصر)
• صفحة سداد آمنة: https://checkouts.kashier.io/ar/paymentpage?ppLink=PP-3120277304,live

بعد الدفع ابعت صورة أو إشعار الدفع هنا، وهنأكد العملية ونبدأ شغل حضرتك فوراً.`;

// Compact reference for AI system prompts (instructs the model not to invent numbers).
export function buildPaymentPromptBlock(): string {
  return `طرق الدفع الرسمية (استخدمها كما هي عند طلب الدفع أو عند جاهزية العميل، وممنوع منعاً باتاً اختراع أي رقم أو حساب):\n${PAYMENT_BLOCK}`;
}

/**
 * Single source of truth for the OFFICIAL 2026 service prices & packages.
 * Every AI prompt (webhook auto-reply, Claude closing, co-pilot variants) and the
 * hallucination guard MUST read from here — never hard-code prices inline again.
 * Mirrors CVeeez_Pricing_Guide_2026 v3.
 */
export const PRICING_BLOCK = `خدمات CVeeez والأسعار الرسمية 2026 (بالجنيه المصري — ممنوع اختراع أي رقم):

📄 السيرة الذاتية:
- ATS CV + Cover Letter: لغة واحدة 250 · لغتين (عربي+إنجليزي) 450 · لغة مختلفة 400 · خبرات كبيرة (+10 صفحات) 500
- Standard CV (تصميم بألوان وصورة): لغة واحدة 200 · لغتين 350 · لغة مختلفة 350 · خبرات كبيرة 500
- تعديل/تحسين سيرة موجودة 150 (لو إعادة كتابة كاملة أو تغيير الهيكل = سعر سيرة جديدة 250)
- Europass (تنسيق أوروبي معتمد + Cover Letter) 500
- Gulf CV 500 — مزدوجة اللغة (عربي + إنجليزي في نفس الصفحة side-by-side)، للسوق السعودي والخليجي

🌐 Portfolio (اسأل العميل دايماً الأول: محتاج PDF تبعته للشركات، ولا Landing Page صفحة ويب برابط شخصي؟):
- PDF احترافي: أفراد 1000 · شركات 2000
- Landing Page (صفحة ويب فعلية + دومين سنة كاملة باسم العميل): أفراد 1500 · شركات 2500

💼 LinkedIn ومواقع التوظيف:
- LinkedIn حساب شخصي 500 · صفحة شركة (Company Page) 2000
- تنسيق وتجهيز 10 مواقع توظيف 700

📦 الباقات التوفيرية الدائمة (اعرضها كباقة كاملة، مش خدمات منفصلة):
- ATS + Cover Letter + LinkedIn: لغة واحدة 650 · لغتين 800
- ATS + Standard CV: 350
- الباقة الشاملة (ATS + Standard + LinkedIn) 750 ⭐ الأكثر طلباً
- باقة VIP (ATS عربي + ATS إنجليزي + Cover Letter عربي + إنجليزي + Standard إنجليزي + LinkedIn + كارد أونلاين) 980 (بدل 1200)

🎯 باقات التوظيف (الأكثر طلباً — اعرضها كمنيو بترتيب anchor-down من الأغلى للأرخص، ورشّح الأنسب لمرحلة العميل):
- 🔴 الباقة البريميوم 1490 (وكانت 2500): CV عربي + إنجليزي (ATS) + Cover Letter + تطوير كامل لبروفايل لينكدإن + 10 مواقع توظيف + Portfolio + متابعة — للخبرات الكبيرة والشركات الكبيرة وفرص الخليج
- 🟡 الباقة المتكاملة 890: نفس محتوى باقة الانطلاق + مراجعة احترافية + تعديلين — للخبرة المتوسطة
- 🟢 باقة الانطلاق 560: CV عربي + إنجليزي (ATS) + Cover Letter + ملف تنفيذي لتطوير لينكدإن — للخريج الجديد وبداية المشوار

⚡ تسليم مستعجل (لـ ATS / Standard CV فقط، سعر إضافي فوق سعر الخدمة): خلال 3 ساعات +400 · خلال 12 ساعة +350

🔥 عروض خاصة معتمدة بخصم 20% (اعرضها للي يطلب خصم بدل ما تنزل سعر من نفسك):
- Career Starter (ATS لغة + LinkedIn) 600 بدل 750
- Bilingual Pro (ATS لغتين + Standard لغتين + LinkedIn) 1040 بدل 1300
- Gulf Career (ATS + Gulf CV + LinkedIn) 1000 بدل 1250
- Portfolio Master (ATS + Landing Page + LinkedIn) 1800 بدل 2250
- Job Hunter Pro (ATS لغتين + LinkedIn + 10 مواقع) 1320 بدل 1650
- Executive Package (ATS خبرات كبيرة + LinkedIn + Portfolio PDF) 1600 بدل 2000
- Company Branding (LinkedIn Company Page + Company Landing Page) 3600 بدل 4500

⏱️ مواعيد التسليم: CV عادي 24 ساعة (خبرات كبيرة 48) · Europass/Gulf/تعديل 24 ساعة · Portfolio PDF 3 أيام عمل · Landing Page 5-7 أيام · LinkedIn 10 أيام · 10 مواقع 5-7 أيام · باقات التوظيف حسب مكوّناتها (CV 24 ساعة + لينكدإن لحد 10 أيام). التسليم يبدأ من لحظة استلام البيانات كاملة + الدفع.

📌 سياسات مهمة: تعديلات مجانية غير محدودة لحد ما العميل يرضى 100% · إضافتان مجانيتان أول شهر · أي خصم مخصص فوق الـ20% لازم موافقة الإدارة الأول — قول "خليني أراجع مع الإدارة وأرد عليك حالاً" ومتأكدش على خصم من نفسك.`;

/**
 * Structured catalog for the "تسجيل البيع" dialog (single source of truth for the
 * sellable items + prices, mirroring PRICING_BLOCK above). ids are stable — they
 * are stored on the `sales` record, so never rename an existing id.
 */
export interface SalePackage { id: string; name: string; price: number; group: string }
export const SALE_PACKAGES: SalePackage[] = [
  // 📄 السيرة الذاتية
  { id: 'ats_1lang', name: 'ATS CV + Cover Letter — لغة واحدة', price: 250, group: 'السيرة الذاتية' },
  { id: 'ats_2lang', name: 'ATS CV + Cover Letter — لغتين', price: 450, group: 'السيرة الذاتية' },
  { id: 'ats_difflang', name: 'ATS CV — لغة مختلفة', price: 400, group: 'السيرة الذاتية' },
  { id: 'ats_senior', name: 'ATS CV — خبرات كبيرة (+10 صفحات)', price: 500, group: 'السيرة الذاتية' },
  { id: 'std_1lang', name: 'Standard CV — لغة واحدة', price: 200, group: 'السيرة الذاتية' },
  { id: 'std_2lang', name: 'Standard CV — لغتين', price: 350, group: 'السيرة الذاتية' },
  { id: 'std_difflang', name: 'Standard CV — لغة مختلفة', price: 350, group: 'السيرة الذاتية' },
  { id: 'std_senior', name: 'Standard CV — خبرات كبيرة', price: 500, group: 'السيرة الذاتية' },
  { id: 'cv_edit', name: 'تعديل/تحسين سيرة موجودة', price: 150, group: 'السيرة الذاتية' },
  { id: 'europass', name: 'Europass (تنسيق أوروبي + Cover Letter)', price: 500, group: 'السيرة الذاتية' },
  { id: 'gulf_cv', name: 'Gulf CV (مزدوجة اللغة — الخليج)', price: 500, group: 'السيرة الذاتية' },
  // 🌐 Portfolio
  { id: 'portfolio_pdf_indiv', name: 'Portfolio PDF — أفراد', price: 1000, group: 'Portfolio' },
  { id: 'portfolio_pdf_company', name: 'Portfolio PDF — شركات', price: 2000, group: 'Portfolio' },
  { id: 'landing_indiv', name: 'Landing Page — أفراد (+دومين سنة)', price: 1500, group: 'Portfolio' },
  { id: 'landing_company', name: 'Landing Page — شركات', price: 2500, group: 'Portfolio' },
  // 💼 LinkedIn ومواقع التوظيف
  { id: 'linkedin_personal', name: 'LinkedIn — حساب شخصي', price: 500, group: 'LinkedIn' },
  { id: 'linkedin_company', name: 'LinkedIn — صفحة شركة', price: 2000, group: 'LinkedIn' },
  { id: 'job_sites_10', name: 'تجهيز 10 مواقع توظيف', price: 700, group: 'LinkedIn' },
  // 📦 الباقات التوفيرية
  { id: 'pkg_ats_cover_li_1', name: 'باقة: ATS + Cover + LinkedIn — لغة', price: 650, group: 'الباقات' },
  { id: 'pkg_ats_cover_li_2', name: 'باقة: ATS + Cover + LinkedIn — لغتين', price: 800, group: 'الباقات' },
  { id: 'pkg_ats_std', name: 'باقة: ATS + Standard CV', price: 350, group: 'الباقات' },
  { id: 'pkg_shamela', name: 'الباقة الشاملة (ATS + Standard + LinkedIn) ⭐', price: 750, group: 'الباقات' },
  { id: 'pkg_motakamela', name: 'VIP (ATS ع+إن + Cover ع+إن + Standard إن + LinkedIn + كارد أونلاين)', price: 980, group: 'الباقات' },
  // 🎯 باقات التوظيف (تستبدل "وظيفتك علينا")
  { id: 'career_launch', name: 'باقة الانطلاق (ATS لغتين + Cover + ملف لينكدإن)', price: 560, group: 'باقات التوظيف' },
  { id: 'career_integrated', name: 'الباقة المتكاملة (الانطلاق + مراجعة + تعديلين)', price: 890, group: 'باقات التوظيف' },
  { id: 'career_premium', name: 'الباقة البريميوم (ATS لغتين + Cover + لينكدإن كامل + 10 مواقع + Portfolio + متابعة)', price: 1490, group: 'باقات التوظيف' },
  // 🔥 عروض الخصم 20%
  { id: 'offer_career_starter', name: 'عرض: Career Starter (ATS لغة + LinkedIn)', price: 600, group: 'عروض الخصم' },
  { id: 'offer_bilingual_pro', name: 'عرض: Bilingual Pro', price: 1040, group: 'عروض الخصم' },
  { id: 'offer_gulf_career', name: 'عرض: Gulf Career', price: 1000, group: 'عروض الخصم' },
  { id: 'offer_portfolio_master', name: 'عرض: Portfolio Master', price: 1800, group: 'عروض الخصم' },
  { id: 'offer_job_hunter_pro', name: 'عرض: Job Hunter Pro', price: 1320, group: 'عروض الخصم' },
  { id: 'offer_executive', name: 'عرض: Executive Package', price: 1600, group: 'عروض الخصم' },
  { id: 'offer_company_branding', name: 'عرض: Company Branding', price: 3600, group: 'عروض الخصم' },
  // 🎯 «وظيفتك علينا» — رجعت بقرار المالك (أغسطس 2026) بنفس أسعارها القديمة.
  //
  // ⚠️ الاسم رجع، **الوعد لأ**. الـAI لسه ممنوع بالكود يوعد بوظيفة أو يضمن توظيف
  // (`hallucination-guard.ts` و`field-knowledge.ts` و`faq-cache.ts` و
  // `funnel/default-flow.ts` و`funnel-editor.ts`). الباقة بتتوصف بمكوّناتها
  // الفعلية — سيرة ذاتية + Cover + لينكدإن + مواقع + بورتفوليو + متابعة —
  // ومحدش بيقول للعميل «هنجيبلك شغل».
  { id: 'job_for_you_basic', name: 'وظيفتك علينا — Basic', price: 2500, group: 'وظيفتك علينا' },
  { id: 'job_for_you_premium', name: 'وظيفتك علينا — Premium', price: 3500, group: 'وظيفتك علينا' },
  { id: 'basic', name: 'الأساسية — Standard CV (لغة واحدة)', price: 200, group: 'قديمة' },
  { id: 'advanced', name: 'المتقدمة — ATS + Cover Letter (لغة واحدة)', price: 250, group: 'قديمة' },
  { id: 'vip', name: 'VIP — ATS + Cover Letter (لغتين)', price: 450, group: 'قديمة' },
];

/**
 * Compact pricing reference for low-budget fallback prompts (e.g. Zen fallback)
 * where the full block is too large. Keep the high-frequency items only.
 */
export const PRICING_BLOCK_COMPACT = `أسعار CVeeez 2026 الرسمية (بالجنيه — ممنوع اختراع أي رقم):
- ATS CV + Cover Letter: لغة 250 · لغتين 450 · مختلفة 400 · خبرات كبيرة 500
- Standard CV: لغة 200 · لغتين 350 · خبرات كبيرة 500 · تعديل سيرة موجودة 150
- Portfolio: PDF أفراد 1000/شركة 2000 · Landing Page أفراد 1500/شركة 2500 (اسأل الأول: PDF ولا Landing Page؟)
- LinkedIn 500 · صفحة شركة 2000 · 10 مواقع توظيف 700 · Europass 500 · Gulf CV 500
- باقات: الشاملة (ATS+Standard+LinkedIn) 750 · VIP (ATS ع+إن + Cover ع+إن + Standard إن + LinkedIn + كارد) 980 · ATS+LinkedIn لغة 650/لغتين 800
- باقات التوظيف (anchor-down من الأغلى): البريميوم 1490 (كانت 2500) · المتكاملة 890 · الانطلاق 560
- تسليم مستعجل (ATS/Standard): 3 ساعات +400 · 12 ساعة +350
- عروض 20% معتمدة: Career Starter 600 · Gulf Career 1000 · Job Hunter Pro 1320 · Executive 1600
- أي خصم إضافي فوق 20% لازم موافقة الإدارة — متأكدش من نفسك.`;

/**
 * Highest legitimate single quote in the official guide (Company Branding offer = 3600).
 * The hallucination guard upper bound must be >= this.
 */
export const OFFICIAL_MAX_PRICE = 3600;
