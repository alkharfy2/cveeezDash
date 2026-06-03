/**
 * Single source of truth for OFFICIAL 2026 payment methods.
 * The AI (webhook/closing/copilot) and the instant-FAQ MUST use these exact
 * details — never invent account numbers. Update here only.
 */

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
- الباقة المتكاملة (ATS + LinkedIn + 10 مواقع توظيف) 1000

🎯 باقة "وظيفتك علينا" (بحث وظيفي شامل 30 يوم + تقديم نيابة عن العميل على 10+ منصات + ضمان استرداد لو مفيش مقابلة):
- Basic 2500 · Premium (+LinkedIn +ATS CV +متابعة مكثفة) 3500

⚡ تسليم مستعجل (لـ ATS / Standard CV فقط، سعر إضافي فوق سعر الخدمة): خلال 3 ساعات +400 · خلال 12 ساعة +350

🔥 عروض خاصة معتمدة بخصم 20% (اعرضها للي يطلب خصم بدل ما تنزل سعر من نفسك):
- Career Starter (ATS لغة + LinkedIn) 600 بدل 750
- Bilingual Pro (ATS لغتين + Standard لغتين + LinkedIn) 1040 بدل 1300
- Gulf Career (ATS + Gulf CV + LinkedIn) 1000 بدل 1250
- Portfolio Master (ATS + Landing Page + LinkedIn) 1800 بدل 2250
- Job Hunter Pro (ATS لغتين + LinkedIn + 10 مواقع) 1320 بدل 1650
- Executive Package (ATS خبرات كبيرة + LinkedIn + Portfolio PDF) 1600 بدل 2000
- Company Branding (LinkedIn Company Page + Company Landing Page) 3600 بدل 4500

⏱️ مواعيد التسليم: CV عادي 24 ساعة (خبرات كبيرة 48) · Europass/Gulf/تعديل 24 ساعة · Portfolio PDF 3 أيام عمل · Landing Page 5-7 أيام · LinkedIn 10 أيام · 10 مواقع 5-7 أيام · وظيفتك علينا 30 يوم. التسليم يبدأ من لحظة استلام البيانات كاملة + الدفع.

📌 سياسات مهمة: تعديلات مجانية غير محدودة لحد ما العميل يرضى 100% · إضافتان مجانيتان أول شهر · أي خصم مخصص فوق الـ20% لازم موافقة الإدارة الأول — قول "خليني أراجع مع الإدارة وأرد عليك حالاً" ومتأكدش على خصم من نفسك.`;

/**
 * Compact pricing reference for low-budget fallback prompts (e.g. Zen fallback)
 * where the full block is too large. Keep the high-frequency items only.
 */
export const PRICING_BLOCK_COMPACT = `أسعار CVeeez 2026 الرسمية (بالجنيه — ممنوع اختراع أي رقم):
- ATS CV + Cover Letter: لغة 250 · لغتين 450 · مختلفة 400 · خبرات كبيرة 500
- Standard CV: لغة 200 · لغتين 350 · خبرات كبيرة 500 · تعديل سيرة موجودة 150
- Portfolio: PDF أفراد 1000/شركة 2000 · Landing Page أفراد 1500/شركة 2500 (اسأل الأول: PDF ولا Landing Page؟)
- LinkedIn 500 · صفحة شركة 2000 · 10 مواقع توظيف 700 · Europass 500 · Gulf CV 500
- باقات: الشاملة (ATS+Standard+LinkedIn) 750 · المتكاملة (+10 مواقع) 1000 · ATS+LinkedIn لغة 650/لغتين 800
- وظيفتك علينا (بحث وظيفي 30 يوم): Basic 2500 · Premium 3500
- تسليم مستعجل (ATS/Standard): 3 ساعات +400 · 12 ساعة +350
- عروض 20% معتمدة: Career Starter 600 · Gulf Career 1000 · Job Hunter Pro 1320 · Executive 1600
- أي خصم إضافي فوق 20% لازم موافقة الإدارة — متأكدش من نفسك.`;

/**
 * Highest legitimate single quote in the official guide (Premium "وظيفتك علينا" = 3500,
 * Company Branding offer = 3600). The hallucination guard upper bound must be >= this.
 */
export const OFFICIAL_MAX_PRICE = 3600;
