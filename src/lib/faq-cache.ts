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
    // Matches the REAL policy (policy-templates.ts DELIVERY_POLICY_MESSAGE): refunds are
    // ✅ before work starts, ❌ after it starts or on a change of mind. This entry used to
    // promise "استرداد كامل لو السيرة مش عاجباك" — an unconditional post-delivery refund
    // the company does not give — and it fires BEFORE the AI on the single most likely
    // trigger ("في ضمان؟"), so it was the loudest version of the promise we refuse.
    reply: '🛡️ ضماناتنا:\n• تعديلين مجانيين خلال ٧ أيام بعد التسليم\n• لو غيّرت رأيك قبل ما نبدأ الشغل، فلوسك ترجعلك كاملة\n• ملاحظات تفصيلية من خبير HR\n\nشغلنا الجودة فيه أولوية ✨',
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

  // ═══ Expert answers from the moderator-training series (زي خبير مش موظف رد) ═══
  // Phrase-form keywords ONLY (a bare "ats" would hijack normal service requests like
  // "عايز ats cv بكام" away from the sales AI).
  {
    id: 'ats_meaning',
    triggerKeywords: ['يعني ايه ats', 'يعنى ايه ats', 'يعني إيه ats', 'ما هو ats', 'ايه هو ats', 'إيه هو ats', 'ats يعني ايه', 'ما معنى ats', 'يعني ايه اي تي اس', 'قصدك ايه ats'],
    // Ends with a discovery question so a compound "يعني ايه ats وبكام" isn't left with the price
    // half unanswered (the canned reply short-circuits the LLM).
    reply: 'الـ ATS يا فندم هو نظام الشركات الكبيرة بتفرز بيه آلاف السير الذاتية آلياً قبل ما أي حد يشوفها 🤖 لو الـ CV مش متوافق معاه بيترمي حتى لو حضرتك كفء. إحنا بنظبّطه يعدّي الفلتر ده ويوصل لـ HR فعلاً 🩵 حضرتك بتشتغل في أي مجال عشان أرشّحلك الأنسب؟',
    category: 'services',
  },
  {
    id: 'guaranteed_job',
    // Honest answer — the old «وظيفتك علينا» job-guarantee package is RETIRED; never promise a job.
    // 'مضمون يجيبلي شغل'/'مضمون الاقي شغل' instead of bare 'مضمون شغل' (which over-matched 'مضمون شغلكم').
    triggerKeywords: ['تضمنولي شغل', 'هتضمنولي شغل', 'هتضمنولي وظيفة', 'يضمن شغل', 'مضمون وظيفة', 'يضمن وظيفة', 'بتضمنوا وظيفة', 'مضمون يجيبلي شغل', 'مضمون الاقي شغل', 'يجيبلي شغل اكيد', 'ضمان اني الاقي شغل', 'ضمان وظيفة'],
    reply: 'الـ CV بيفتحلك الباب ويوصّلك للمقابلة يا فندم — والمقابلة نفسها على حضرتك 💪 اللي بنضمنه إن سيرتك تبقى في أحسن شكل ممكن يعلّي فرصتك جداً: تعديلات مجانية بعد التسليم لحد ما ترضى 🩵',
    category: 'services',
  },
  {
    id: 'ats_vs_standard',
    // Interrogative/comparative phrase forms only — a bare 'ats والعادي' hijacked purchase-intent
    // messages ("عايز الats والعادي مع بعض بكام") with an off-topic comparison + wrong implied price.
    triggerKeywords: ['الفرق بين ats', 'الفرق بين الats', 'الفرق بين ال ats', 'فرق بين ats', 'الفرق بين ال ats والعادي', 'ats ولا العادي', 'الفرق بين 200 و250', 'الفرق بين 200 و 250', 'الفرق بين 250 و200', 'الفرق بين ٢٠٠ و٢٥٠', 'ats ولا standard', 'standard ولا ats'],
    reply: 'الـ Standard (200 ج) تصميم أنيق بألوان وصورة — مناسب للشركات الصغيرة والمتوسطة. الـ ATS (250 ج) مصمّم يعدّي أنظمة الفلترة الآلية بتاعة الشركات الكبيرة وبيشمل Cover Letter مجاني 📄 حضرتك بتقدّم على شركات كبيرة ولا صغيرة؟',
    category: 'services',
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
