/**
 * LinkedIn services knowledge for the AI — keyword-gated so it is injected only
 * when the client actually asks about LinkedIn (zero token cost otherwise).
 * Source: CVeeez LinkedIn optimization methodology (Parts 1 & 2).
 */

const LINKEDIN_KEYWORDS = [
  'لينكد', 'لينكدان', 'لينكدإن', 'لنكد', 'linkedin', 'linked in', 'بروفايل', 'profile',
];

const LINKEDIN_KNOWLEDGE = `═══ معرفة خدمة LinkedIn (استخدمها لما العميل يسأل عن لينكدإن فقط) ═══
خدمات CVeeez للينكدإن:
- تحسين الحساب الشخصي (LinkedIn Personal Account): 500 جنيه
- تجهيز صفحة شركة (LinkedIn Company Page): 2000 جنيه
- تنسيق وتجهيز 10 مواقع توظيف: 700 جنيه

اللي بيتعمل في تحسين البروفايل الشخصي:
- Headline احترافي بكلمات مفتاحية يظهرك في بحث الـ Recruiters
- قسم About بصيغة (Hook ثم Value ثم Proof ثم CTA) يحكي قصتك ويبيع خبرتك
- الخبرات Experience بصيغة إنجازات بأرقام (XYZ) مش مجرد مسؤوليات
- المهارات Skills وترتيبها والـ Endorsements
- صورة شخصية + Banner احترافي + Custom URL
- إعداد Open to Work واستهداف وظائف ومدن (مهم جداً لسوق الخليج)
- تحسين الظهور في بحث الـ Recruiters وزيادة مشاهدات البروفايل ورسائل الـ InMail

القيمة للعميل: بروفايل قوي = تظهر للـ Recruiters في الخليج ومصر، تستقبل فرص أكتر، وتنافس على وظائف أعلى. مش مجرد تعديل شكلي.
القاعدة: ممنوع اختراع أسعار أو وعود توظيف مضمونة. لو العميل جاد، اعرض الباقة المناسبة ووجّهه لإتمام الطلب.`;

export function getLinkedInKnowledge(message: string): string {
  if (!message) return '';
  const lower = message.toLowerCase();
  return LINKEDIN_KEYWORDS.some((k) => lower.includes(k)) ? LINKEDIN_KNOWLEDGE : '';
}
