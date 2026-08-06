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
      'افهم حضرتك تماماً. الأسعار ثابتة يا فندم لأننا بنظبط الـ CV على مجالك بالظبط ونعلّي الـ ATS score، وفيه تعديلات مجانية لحد ما حضرتك ترضى 100%. ولو حابب، متاح تدفع 50% دلوقتي و50% بعد ما تستلم وتراجع 🩵',
    rationale: 'Calm value framing + holds price politely + lowers risk with 50/50 split (the real winning move) instead of ROI-guilt math and an assumptive close',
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
      'كويس إنك بتقارن يا فندم 👍 اللي بيميّزنا إننا بنظبط الـ CV على كلمات مجالك المفتاحية عشان يعدّي فلتر الـ ATS، وبتشوف سيرتك قبل ما تدفع، وتعديلات مجانية بعد التسليم لحد ما ترضى. تحب أبعتلك نموذج من شغلنا في مجالك؟',
    rationale: 'Validates comparison + real differentiators (ATS keywords, unlimited free edits, refund) + offers a concrete sample — no fabricated client counts',
  },

  // ═══ Trust / doubt ═══
  {
    id: 'is_real',
    triggerKeywords: ['موثوق', 'حقيقي', 'مش نصب', 'تاكد', 'فعلاً', 'صحيح'],
    category: 'trust',
    recommendedReply:
      'نسيب الشغل يتكلم 🌟 حضرتك بتشوف سيرتك الأول وتقول رأيك وبعدين تدفع، وتعديلات مجانية بعد التسليم لحد ما ترضى. تحب أبعتلك نماذج من شغلنا؟',
    rationale: 'Risk reversal + real proof offer (samples + actual reviews) — no fabricated client counts',
  },

  // ═══ Commitment ═══
  {
    id: 'maybe_later',
    triggerKeywords: ['ممكن لاحقًا', 'لما الراتب', 'لما أحتاج', 'أكيد قريب'],
    category: 'commitment',
    recommendedReply:
      'تمام يا فندم، خد وقتك. أنا موجود في أي وقت تحب نبدأ، وهتلاقي نفس الخدمة والسعر مستنيينك 🩵',
    rationale: 'Patient, no fake time-limited price hold — the real winners simply wait without pressure',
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
      'صح فعلاً فيه ناس بأسعار أقل يا فندم. الفرق إن الـ ATS محتاج keywords مظبوطة لمجالك بالظبط — ولو الكلمات دي مش موجودة، ممكن الـ recruiter ما يشوفش الـ CV أصلاً. إحنا بنحلل مجالك ونظبط الكلمات دي بإيد كاتب متخصص. تحب أبعتلك نموذج من مجالك؟',
    rationale: 'Acknowledges (no defensiveness) → educates on the real ATS filter problem → differentiates by specialization → offers a concrete sample. No fabricated percentage.',
  },

  // ═══ Additions from the moderator-training series (Files 2+3) — Jul 2026 ═══

  // (4) "معنديش وقت" — flip it: the service IS the time-saver (done-for-you)
  {
    id: 'no_time',
    triggerKeywords: ['معنديش وقت', 'مش فاضي', 'مشغول جدا', 'مليش وقت', 'وقتي ضيق', 'مش هلحق اعمل'],
    category: 'time',
    recommendedReply:
      'عشان كده بالظبط الخدمة دي هتريّح حضرتك يا فندم — إحنا اللي هنعمل الشغل كله، حضرتك مش محتاج وقت. ابعتلنا البيانات بس وسيب الباقي علينا 🩵',
    rationale: 'Converts the "no time" objection into a reason to buy (done-for-you) instead of arguing — the file-3 "flip the objection" move.',
  },

  // (5) "قدّمت قبل كده ومنفعش" — past failure becomes the reason to switch.
  // Keywords REQUIRE a failure signal — a bare "عملت cv قبل كده" also fires on returning
  // customers asking for a 150-EGP edit, wrongly disparaging (possibly our own) existing CV.
  {
    id: 'tried_before',
    triggerKeywords: ['قدمت ومنفعش', 'عملت cv ومنفعش', 'عملت سيره ومنفعش', 'اللي عندي منفعش', 'منفعش معايا', 'مجابش نتيجة', 'السيره القديمة منفعتش', 'عملت cv قبل كده ومنفعش'],
    category: 'doubt',
    recommendedReply:
      'ده بالظبط سبب إن حضرتك محتاجنا — لو الطريقة القديمة كانت نفعت مكنّاش هنا. خلّينا نعملك CV مختلف فعلاً يعدّي الفلتر الآلي ويوصّلك لمقابلات. تحب نبدأ؟',
    rationale: 'Reframes past failure as the reason to switch (file-3 flip). No fabricated stats; ends with a soft close question.',
  },

  // (6) "هستنى لما أجمّع فلوس" — honest opportunity cost + the real winning 50/50 move.
  // Dropped 'اول الشهر ادفع' — it fired on installment CONFIRMATIONS ("تمام اول الشهر ادفع الباقي").
  {
    id: 'save_up',
    triggerKeywords: ['لما اجمع', 'لما أجمع', 'اجمع فلوس', 'أجمع فلوس', 'مش معايا دلوقتي', 'مش معايا فلوس', 'لما يبقى معايا', 'هستنى شوية عشان الفلوس'],
    category: 'price',
    recommendedReply:
      'تمام يا فندم، أفهمك. بس كل شهر بنستنّى فيه ممكن تكون فيه فرص شغل بتفوت. لو حابب نبدأ خفيف — متاح تدفع 50% دلوقتي و50% بعد ما تشوف المسودة. تحب نبدأ كده؟',
    rationale: 'Honest opportunity-cost framing (no fake scarcity) + the proven 50/50 deposit to lower the barrier. Matches persona rules.',
  },

  // (7) "مش عارف أختار" — decision paralysis → diagnostic lead (the two golden questions)
  {
    id: 'cant_choose',
    triggerKeywords: ['مش عارف اختار', 'مش عارف أختار', 'محتار', 'انهي باقة احسن', 'أنهي باقة أحسن', 'انهي احسن', 'رشحلي', 'اختارلي'],
    category: 'commitment',
    // One question per turn (persona rule) — lead with the field; ask مصر/برة next turn.
    recommendedReply:
      'عادي خالص يا فندم، عشان كده أنا هنا 🌟 قوللي مجال حضرتك إيه وأنا أرشّحلك الأنسب ليك بالظبط. مش محتاج تختار لوحدك.',
    rationale: 'Turns decision paralysis into a diagnostic lead (file-3). Uses the two golden questions; helps rather than pressures.',
  },

  // (8) "مش متأكد إن ده هيفرق" — efficacy doubt (distinct from is_real/scam doubt)
  {
    id: 'doubt_it_works',
    // 'اتأكد ازاي انه' not bare 'اتأكد ازاي' — the bare form fired on payment-verification asks
    // ("اتأكد ازاي ان الفلوس وصلت؟").
    triggerKeywords: ['هيفرق معايا', 'يفرق معايا', 'هينفع معايا', 'بيجيب نتيجة فعلا', 'مش متأكد يفرق', 'اتأكد ازاي انه', 'اتأكد ان ده هيفرق'],
    category: 'doubt',
    recommendedReply:
      'سؤال منطقي يا فندم. اللي بنعمله إن الـ CV يعدّي فلتر الـ ATS ويوصل لـ HR بكلمات مجالك المفتاحية — وحضرتك شايف سيرتك قبل ما تدفع، وتعديلات مجانية بعد التسليم لحد ما ترضى. يعني مفيش مخاطرة عليك. تحب أبعتلك نموذج من مجالك؟',
    rationale: 'Efficacy doubt handled by risk reversal (unlimited edits + refund) + concrete sample offer. No guaranteed-job claim.',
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
