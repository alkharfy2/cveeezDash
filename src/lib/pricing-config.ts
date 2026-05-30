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
