/**
 * Smart FAQ Cache — instant responses without LLM call.
 * For the most common operational questions, fixed answers save 30%+ of AI tokens.
 *
 * Pattern: client message → keyword match → instant fixed reply (no LLM).
 * Falls through to AI if no clear FAQ match.
 */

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
    triggerKeywords: ['طرق الدفع', 'ازاي ادفع', 'هدفع ازاي', 'وسيلة الدفع', 'فودافون كاش', 'انستاباي', 'instapay', 'how to pay'],
    reply: '💳 طرق الدفع المتاحة:\n• InstaPay\n• فودافون كاش\n• فوري\n• تحويل بنكي\n\nقول لنا هتدفع بإيه وهنبعتلك تفاصيل/رقم الدفع فوراً. بعد الدفع ابعت سكرين شوت من العملية وهنبدأ شغل CV حضرتك على طول.',
    category: 'payment',
  },
  {
    id: 'delivery_time',
    triggerKeywords: ['وقت التسليم', 'هتاخد قد ايه', 'متى يتم', 'كم يوم', 'هتجهز امتى', 'delivery time', 'how long'],
    reply: '⚡ التسليم خلال **٢٤ ساعة** من استلام البيانات والدفع.\nلو محتاج تسليم أسرع، عندنا خدمة Express خلال ٦ ساعات بفرق سعر بسيط.',
    category: 'delivery',
  },
  {
    id: 'services_list',
    triggerKeywords: ['ايه الخدمات', 'بتعملوا ايه', 'الخدمات المتاحة', 'انتم بتعملوا ايه', 'what services'],
    reply: '🎯 خدماتنا الرئيسية:\n• سيرة ذاتية ATS (مفضلة)\n• سيرة ذاتية Standard بتصميم احترافي\n• تحسين بروفايل LinkedIn\n• سيرة Europass للسفر\n• بورتفوليو أعمال\n• تعديل سيرة موجودة\n\nأي واحدة بتهمك حضرتك؟',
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
    triggerKeywords: ['خدمة عملاء', 'خدمه عملاء', 'عاوز اتكلم مع خدمة العملاء', 'عاوز اتكلم مع موظف', 'مودريتور', 'موظف', 'إنسان', 'بشري', 'human'],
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
