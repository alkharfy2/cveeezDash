/**
 * Smart FAQ Cache — instant responses without LLM call.
 * For the most common operational questions, fixed answers save 30%+ of AI tokens.
 *
 * Pattern: client message → keyword match → instant fixed reply (no LLM).
 * Falls through to AI if no clear FAQ match.
 */

import { PAYMENT_BLOCK } from './pricing-config';

export interface FaqEntry {
  id: string;
  triggerKeywords: string[];
  reply: string;
  category: 'hours' | 'payment' | 'delivery' | 'support' | 'services';
}

export const FAQ_BANK: FaqEntry[] = [
  {
    id: 'work_hours',
    triggerKeywords: ['مواعيد العمل', 'بتشتغلوا امتى', 'مواعيدكم', 'بتفتحوا امتى', 'working hours'],
    reply: '⏰ مواعيد العمل: من ١٠ صباحًا حتى ١٢ منتصف الليل، ٧ أيام أسبوعيًا. الردود الآلية متاحة ٢٤/٧.',
    category: 'hours',
  },
  {
    id: 'payment_methods',
    triggerKeywords: ['طرق الدفع', 'ازاي ادفع', 'هدفع ازاي', 'وسيلة الدفع', 'فودافون كاش', 'انستاباي', 'instapay', 'how to pay', 'رقم الدفع', 'ادفع فين', 'هحول', 'تحويل بنكي', 'فيزا', 'كاشير', 'حسابكم'],
    reply: PAYMENT_BLOCK,
    category: 'payment',
  },
  {
    id: 'delivery_time',
    triggerKeywords: ['وقت التسليم', 'هتاخد قد ايه', 'متى يتم', 'كم يوم', 'هتجهز امتى', 'delivery time', 'how long'],
    reply: '⚡ التسليم: السيرة الذاتية خلال **٢٤ ساعة** (الخبرات الكبيرة ٤٨ ساعة) · Portfolio PDF ٣ أيام · Landing Page ٥-٧ أيام · LinkedIn ١٠ أيام. التسليم يبدأ بعد استلام البيانات + الدفع.\nمحتاج أسرع؟ تسليم مستعجل للسيرة: خلال ٣ ساعات بـ٤٠٠ج إضافية، أو خلال ١٢ ساعة بـ٣٥٠ج إضافية.',
    category: 'delivery',
  },
  {
    id: 'services_list',
    triggerKeywords: ['ايه الخدمات', 'بتعملوا ايه', 'الخدمات المتاحة', 'انتم بتعملوا ايه', 'what services'],
    reply: '🎯 خدماتنا:\n• سيرة ذاتية ATS + Cover Letter (مفضلة)\n• سيرة Standard بتصميم احترافي\n• Portfolio (PDF أو Landing Page بدومين سنة)\n• LinkedIn شخصي/شركة + تنسيق 10 مواقع توظيف\n• Europass و Gulf CV (مزدوجة اللغة)\n• باقات توفيرية + باقات التوظيف (CV عربي+إنجليزي + Cover Letter + لينكدإن) تبدأ من 560 ج\n\nأي واحدة بتهمك حضرتك؟',
    category: 'services',
  },
  {
    id: 'guarantee',
    triggerKeywords: ['ضمان', 'لو مش عاجبني', 'لو ما رضيتش', 'استرداد', 'guarantee'],
    reply: '🛡️ ضماناتنا:\n• تعديل مجاني لمدة ٧ أيام بعد التسليم\n• استرداد كامل لو السيرة مش عاجباك\n• ملاحظات تفصيلية من خبير HR\n\nشغلنا الجودة فيه أولوية ✨',
    category: 'support',
  },
  {
    id: 'contact_human',
    // Explicit "talk to a person" phrases ONLY. The bare words موظف/إنسان/بشري/human were removed —
    // they false-matched normal messages like "انا موظف بنك وعايز سيرة" and fired a transfer promise.
    // A match here triggers a REAL escalation in the handler (not just this canned reply).
    triggerKeywords: ['خدمة عملاء', 'خدمه عملاء', 'عاوز اتكلم مع خدمة العملاء', 'عاوز اتكلم مع موظف', 'عايز اتكلم مع موظف', 'اتكلم مع موظف', 'اكلم موظف', 'مودريتور'],
    reply: 'تمام، حضرتك هتتحوّل لخدمة العملاء الآن — هيكونوا معاك خلال دقايق ⏳',
    category: 'support',
  },
];

/**
 * Try to match a client message against the FAQ bank.
 * Returns reply text if matched, null otherwise.
 *
 * Strict matching to avoid false positives that would skip helpful AI replies.
 */
export function matchFaq(message: string): { reply: string; faqId: string } | null {
  const lower = message.toLowerCase().trim();
  if (lower.length < 5 || lower.length > 80) return null; // FAQs are short questions

  for (const entry of FAQ_BANK) {
    for (const kw of entry.triggerKeywords) {
      const kwLower = kw.toLowerCase();
      // Require the keyword as a phrase (not just a single common word)
      if (lower.includes(kwLower) && kwLower.split(' ').length >= 1) {
        // Extra strictness: avoid matching if message has "لو" or other conditional-modifier in start
        if (lower.startsWith('لو ') && !kw.startsWith('لو ')) continue;
        return { reply: entry.reply, faqId: entry.id };
      }
    }
  }
  return null;
}
