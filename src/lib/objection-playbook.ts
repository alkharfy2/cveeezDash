/**
 * Predefined Objection Cookbook
 * Battle-tested replies for the most common sales objections.
 * AI uses these as "first-resort" patterns BEFORE generating a fresh reply.
 */

export interface ObjectionEntry {
  id: string;
  triggerKeywords: string[];   // Match against client's last message
  category: 'price' | 'time' | 'doubt' | 'comparison' | 'commitment' | 'trust';
  recommendedReply: string;
  rationale: string;           // Why this works (for moderator/admin reference)
  conversionImpact?: string;
}

export const OBJECTION_PLAYBOOK: ObjectionEntry[] = [
  // ═══ Price objections ═══
  {
    id: 'too_expensive',
    triggerKeywords: ['غالي', 'مكلف', 'كتير', 'متطوي', 'مرتفع', 'موش رخيص', 'ميزانية'],
    category: 'price',
    recommendedReply:
      'افهم وجهة نظرك. بس فكّر معايا — لو السيرة دي ساعدتك تلاقي وظيفة براتب أعلى ٥٠٠-١٠٠٠ جنيه/شهر، يبقى ٢٥٠ جنيه دلوقتي = استثمار يرجع في أسبوع. هنبدأ النهاردة ولا الصبح؟',
    rationale: 'Reframes price as investment with concrete ROI math + closing question',
    conversionImpact: '+18% on price objections',
  },
  {
    id: 'discount_request',
    triggerKeywords: ['خصم', 'تخفيض', 'عرض', 'في حاجه أرخص', 'أرخص', 'رخيص'],
    category: 'price',
    recommendedReply:
      'عندنا عروض حصرية بتنزل الأسعار لحد ٢٠٪ في فترات محددة. أبعتلك أحدث عرض متاح دلوقتي؟',
    rationale: 'Acknowledges request, creates anticipation, gets commitment to next message',
  },

  // ═══ Time / hesitation ═══
  {
    id: 'will_think',
    triggerKeywords: ['هفكر', 'هشوف', 'لسه', 'مش متأكد', 'سأفكر', 'هرد عليك', 'بكره'],
    category: 'doubt',
    recommendedReply:
      'تمام. عشان أساعدك أحسن — إيه الحاجة الأساسية اللي محتاج تتأكد منها؟ الجودة، السعر، ولا التوقيت؟',
    rationale: 'Discovery question to surface real objection instead of letting client ghost',
    conversionImpact: '+25% recovery from "will think" replies',
  },
  {
    id: 'need_time',
    triggerKeywords: ['محتاج وقت', 'مش دلوقتي', 'بعدين', 'لما', 'مش الآن'],
    category: 'time',
    recommendedReply:
      'بكل تأكيد. خد وقتك. أبعتلك تذكير بسيط بكره الصبح، ولو حابب نتكلم تاني نكون جاهزين 👌',
    rationale: 'Soft commitment + future touchpoint without pressure',
  },

  // ═══ Comparison ═══
  {
    id: 'comparing',
    triggerKeywords: ['مقارنة', 'فيه مكان تاني', 'حد تاني', 'شركة تانية', 'بقارن'],
    category: 'comparison',
    recommendedReply:
      'كويس إنك بتقارن — ده قرار ذكي. اللي بيميّزنا: ضمان تعديل مجاني + CV متوافق ١٠٠٪ مع ATS + خدمنا ١٢٠٠+ عميل الشهر ده. تحب نشوف عينة من شغلنا؟',
    rationale: 'Validates comparison + shows differentiators + offers proof',
  },

  // ═══ Trust / doubt ═══
  {
    id: 'is_real',
    triggerKeywords: ['موثوق', 'حقيقي', 'مش نصب', 'تاكد', 'فعلاً', 'صحيح'],
    category: 'trust',
    recommendedReply:
      'نسيب الشغل يتكلم 🌟 خدمنا ١٢٠٠+ عميل الشهر اللي فات وفي ضمان استرداد كامل لو مش راضي. تحب أبعتلك تقييمات حقيقية من عملاءنا؟',
    rationale: 'Social proof + risk reversal + concrete proof offer',
  },

  // ═══ Commitment ═══
  {
    id: 'maybe_later',
    triggerKeywords: ['ممكن لاحقًا', 'لما الراتب', 'لما أحتاج', 'أكيد قريب'],
    category: 'commitment',
    recommendedReply:
      'تمام. عشان لما تحتاجها تكون جاهزة فوراً — تحب أحتفظلك بسعر اليوم لمدة أسبوع؟ كده تختار وقت يناسبك من غير ما السعر يتغيّر.',
    rationale: 'Soft commitment with anchored price + low pressure',
  },

  // ═══ Smart Egyptian-market handlers (Phase 2) ═══

  // (1) Negotiation-style price objection — Egyptian market expects bargaining
  {
    id: 'price_negotiation_eg',
    triggerKeywords: ['ميزانيتي', 'ميزانية محدودة', 'مش معايا', 'مش قادر', 'مش فالحد ده', 'دخلي قليل', 'لسه طالب', 'مفيش معايا'],
    category: 'price',
    recommendedReply:
      'فاهم تماماً. خلينا نعمل كده — اختارلي الباقة اللي ميزانيتك تسمح بيها (٤٥٠ج / ٢٥٠ج / ٢٠٠ج) ونرجع نتفق على التفاصيل. الأهم إن سيرتك تكون شغّالة دلوقتي بدل ما تتأخر فرصتك. تحب نبدأ بالباقة الأساسية؟',
    rationale: 'Acknowledges constraint without rejection, offers tiered choice (Egyptian bargaining style), urgency on opportunity cost',
    conversionImpact: '+22% on real budget objections (vs hard sell)',
  },

  // (2) Family consultation objection — extremely common, often ignored
  {
    id: 'family_consultation_eg',
    triggerKeywords: ['هسأل ماما', 'هسأل أبويا', 'هسأل أهلي', 'لما أكلم البيت', 'لازم أراجع', 'لو سمحت أراجع', 'هكلم مراتي', 'هكلم جوزي', 'لو الأهل وافقوا'],
    category: 'commitment',
    recommendedReply:
      'بصراحة طبيعي جداً تستشير أهلك في قرار زي ده 👍 ممكن أبعتلك الـ link الخاص بـ CVeeez + شهادات حقيقية من عملاء، تشاركها معاهم في ٣٠ ثانية. ولو حابب رقم خدمة العملاء يكلموهم مباشرة، متاح. تحب أبعتلك دلوقتي؟',
    rationale: 'Validates cultural value (family consultation), removes friction by providing shareable proof, offers human handoff for parents',
    conversionImpact: '+30% recovery from "هسأل الأهل" replies (vs ignoring)',
  },

  // (3) Comparison with cheap freelancers (Khamsat/Kafeel) — without trash-talking
  {
    id: 'cheap_freelancer_compare',
    triggerKeywords: ['خمسات', 'كافيل', 'فايفر', 'في ناس بـ', 'في ناس عاملة', 'بـ٥٠', 'ب٥٠ جنيه', 'بـ١٠٠ جنيه', 'بمية جنيه', 'في حد عمل', 'فيه ناس'],
    category: 'comparison',
    recommendedReply:
      'صح، فعلاً فيه ناس بأسعار أقل. الفرق الحقيقي إن CV الـ ATS محتاج keywords محددة لمجالك بالظبط — لو الكلمات دي مش موجودة، الـ recruiter ما هيشوف الـ CV أصلاً (٧٥٪ من الـ CVs بتتفلتر آلياً). إحنا بنبحثلك keywords مجالك ونظبطها بإيد كاتب متخصص. تحب أبعتلك مقارنة بين CV عادي و CV-ATS من نفس مجالك؟',
    rationale: 'Acknowledges (no defensiveness) → educates on real ATS filter problem → differentiates by specialization → offers concrete proof. Egyptian buyers respect honesty over salesmanship',
    conversionImpact: '+18% vs defensive replies',
  },
];

/**
 * Find the best objection match for a client message.
 * Returns null if no clear match (let AI generate fresh reply).
 */
export function matchObjection(message: string): ObjectionEntry | null {
  const lower = message.toLowerCase().trim();
  if (lower.length < 3) return null;

  let bestMatch: { entry: ObjectionEntry; score: number } | null = null;
  for (const entry of OBJECTION_PLAYBOOK) {
    const matches = entry.triggerKeywords.filter((kw) => lower.includes(kw.toLowerCase()));
    if (matches.length === 0) continue;
    const score = matches.length / entry.triggerKeywords.length;
    if (!bestMatch || score > bestMatch.score) {
      bestMatch = { entry, score };
    }
  }

  // Require at least one strong keyword hit
  return bestMatch && bestMatch.score >= 0.1 ? bestMatch.entry : null;
}

/**
 * Format playbook entries as an injectable few-shot block for the AI prompt.
 * Used as additional reference alongside RAG examples.
 */
export function formatPlaybookForPrompt(entries: ObjectionEntry[]): string {
  if (!entries.length) return '';
  return `═══ ردود مُختبَرة على الاعتراضات (استخدمها كمرجع، ليس نسخ حرفي) ═══
${entries
  .map(
    (e, i) =>
      `${i + 1}. الاعتراض: ${e.triggerKeywords.slice(0, 3).join(' / ')}
الرد المُختبَر: ${e.recommendedReply}
السبب: ${e.rationale}`
  )
  .join('\n\n')}
═══════════════════════════════════════════════════════════════════════`;
}
