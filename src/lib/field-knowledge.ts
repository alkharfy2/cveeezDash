/**
 * Field / domain expertise for the sales AI — keyword-gated so each block is
 * injected ONLY when the client's message asks about that topic (zero token cost
 * otherwise). Same pattern as linkedin-knowledge.ts.
 *
 * Source: CVeeez moderator training series — File 1 (الأساس) + الدليل الشامل,
 * distilled in docs/moderator-ai-knowledge/. Rules baked in: NO prices here
 * (prices live in pricing-config.ts — the single source of truth), NO job
 * guarantee ever («وظيفتك علينا» is retired), warm tone (حضرتك/يا فندم).
 * Blocks are references the model paraphrases SHORT — not verbatim paragraphs
 * (except the pre-written ✅ lines, which are safe to send as-is).
 */

interface FieldBlock {
  id: string;
  keywords: string[];
  text: string;
}

const FIELD_BLOCKS: FieldBlock[] = [
  // A — يعني إيه ATS / ليه الشركات مبتردش / "أقدر أعمله ببلاش"
  {
    id: 'ats_explainer',
    // Phrase-form keywords only — a bare 'ats' over-injects on every ATS pricing chat and
    // even false-matches Latin words (whatsapp/stats/formats). Concept lookups («يعني ايه ats»)
    // are answered instantly by the FAQ; this block is for skeptic / why-pay context.
    keywords: ['اي تي اس', 'نظام الفلترة', 'الفلتر الالي', 'الفلتر الآلي', 'بيترمي', 'بيتفلتر', 'أنظمة التوظيف', 'انظمة التوظيف', 'الماكينة بتقرا', 'قوالب مجانية', 'قالب جاهز', 'ببلاش من النت', 'اعمله بنفسي', 'اكتبه بنفسي', 'اعمله لوحدي'],
    text: `عن الـ ATS: نظام الشركات الكبيرة بتفرز بيه آلاف الـ CVs آلياً قبل ما بني آدم يشوفها، وبيدّي كل CV سكور حسب الكلمات المفتاحية. كتير من الـ CVs بتتفلتر آلياً — حتى لو الشخص كفء — لأنها مكتوبة بطريقة النظام بيتعب في قراءتها (جداول/أعمدة/صور/كلمات مجال ناقصة). إحنا بنكتبه بطريقة النظام بيقدر يقراها + نستخرج الكلمات المفتاحية الصح لمجال العميل، فيعدّي الفلتر ويوصل لـ HR فعلاً.
لو قال "أقدر أعمله ببلاش/قالب جاهز": ✅ "القوالب المجانية شكلها حلو بس كتير من الأنظمة الآلية بتتعب في قراءته فيترمي بدري. إحنا بنعمل CV يعدّي النظام ويوصل لموظف التوظيف فعلاً — الفرق مش في الشكل، الفرق إنه يوصل أصلاً 🩵".`,
  },
  // B — الـ HR بيبص على إيه / ليه CV بيتترفض / محبط من عدم الرد
  {
    id: 'hr_rejection',
    // Application-context phrases only — a bare 'مرفوض' also fires on payment-declined messages.
    keywords: ['محدش رد', 'مفيش رد', 'مفيش ردود', 'مفيش حد رد', 'قدمت كتير', 'قدمت ومحدش رد', 'قدمت على كتير', 'اترفضت من', 'مبيقبلوش', 'مبقبلوش', 'مش بيجيلي رد', 'مش بيردوا عليا', 'بيرفضوني', 'الشركات مبتردش'],
    text: `عن قراءة الـ HR: موظف التوظيف بياخد ثواني معدودة بس أول نظرة على الـ CV وبيقرر يكمّل ولا يعدّي. أشهر أسباب الرفض: أخطاء لغوية، تنسيق عشوائي، مهام بدل إنجازات، معلومات مش مرتبطة بالوظيفة. القاعدة الذهبية: "إنجازات مش مهام" — «حققت نتيجة ملموسة» أقوى بكتير من «مسؤول عن كذا»، وإحنا بنطلّع الإنجازات دي من خبرة العميل نفسه.
لو محبط (قدّم كتير ومحدش رد): ✅ "فاهم حضرتك وده محبط فعلاً. المشكلة غالباً مش في حضرتك — الـ CV بيترمي في الفلتر الآلي قبل ما حد يشوفه. خلّينا نظبّطه يعدّي ويوصل لـ HR 🩵". لو قلقان من ضعف خبرته: ✅ "متقلقش خالص — هنبرز مهاراتك ونحوّل خبرتك لإنجازات تلفت نظر الـ HR".`,
  },
  // C — الفرق بين الأنواع (CV/Resume/Cover Letter/Portfolio) + ATS ولا Standard
  {
    id: 'types_diff',
    // Qualified triggers only — a bare 'الفرق بين' fires on package/payment comparisons too.
    keywords: ['الفرق بين cv', 'الفرق بين ال cv', 'الفرق بين السي في', 'الفرق بين السيره', 'الفرق بين ats', 'الفرق بين الانواع', 'فرق بين ats', 'resume', 'ريزوميه', 'ريزيوم', 'cover letter', 'كفر ليتر', 'خطاب تغطية', 'ats ولا standard', 'ولا العادي', 'بورتفوليو ايه', 'لينكدإن ولا cv'],
    text: `الفروق باختصار: CV = ملف مفصّل للتقديم (الأشيع في مصر والخليج). Resume = نسخة مختصرة صفحة/اتنين (شائعة في أمريكا؛ في مصر بيتقال عليها CV). Cover Letter = خطاب «ليه أنا مناسب للوظيفة دي بالذات» — كتير شركات بترفض التقديم من غيره وبييجي مع باقات الـ ATS. Portfolio = معرض أعمال بصري للمجالات الإبداعية/التقنية. LinkedIn = ملف أونلاين بيخلّي الشركات تلاقيك هي (بيشتغل 24 ساعة).
الفرق بين ATS و Standard: الـ Standard تصميم أنيق بألوان وصورة — مناسب للشركات الصغيرة/المتوسطة والمجالات الإبداعية. الـ ATS مصمّم يعدّي أنظمة الفلترة الآلية بتاعة الشركات الكبيرة وبيشمل Cover Letter — لو بيقدّم على شركات كبيرة/multinational رشّح ATS. (الأسعار من قسم الأسعار الرسمي فقط — ممنوع اختراع رقم.)
❗لو الكلام عن Portfolio: اسأل الأول "محتاج PDF تبعته للشركات ولا Landing Page صفحة ويب برابط شخصي؟" قبل أي سعر.`,
  },
  // D — الخليج / أوروبا / السفر / remote
  {
    id: 'markets',
    keywords: ['السعودية', 'السعوديه', 'الخليج', 'الرياض', 'جدة', 'جده', 'الامارات', 'الإمارات', 'دبي', 'قطر', 'الكويت', 'عمان', 'البحرين', 'europass', 'يوروباس', 'اوروبا', 'أوروبا', 'ابتعاث', 'شركة اجنبية', 'شركة أجنبية', 'remote', 'ريموت', 'شغل بره', 'شغل برة', 'اقدم بره', 'اقدم برة'],
    text: `منتج لكل سوق: Gulf CV = مزدوجة اللغة (عربي + إنجليزي في نفس الصفحة side-by-side) للسوق السعودي/الخليجي — مش مجرد ترجمة، ده تنسيق مخصوص عشان الـ HR يقرا باللغتين من غير ما يبدّل بين صفحتين. Europass = التنسيق المعتمد رسمياً في معظم دول الاتحاد الأوروبي (كتير شركات ومنح بتطلبه — الـ CV العادي مش بيكفي). شغل remote / شركة أجنبية = محتاج CV إنجليزي قوي + LinkedIn محترف (الشركات الأجنبية بتعتمد عليه أساساً).
أول ما يقول السعودية/الخليج: ✅ "سوق الخليج له مواصفات خاصة في الـ CV — بنعملك Gulf CV مزدوج اللغة في نفس الصفحة، ده التنسيق اللي الـ HR هناك متعوّد عليه وبيعلّي فرصتك 🩵".`,
  },
];

// Cap injected blocks so an ambiguous message never dumps everything (token guard).
const MAX_BLOCKS = 2;

/**
 * Returns the field-knowledge block(s) whose keywords appear in the message,
 * or '' when none match (zero token cost on the typical pricing chat).
 */
export function getFieldKnowledge(message: string): string {
  if (!message) return '';
  const lower = message.toLowerCase();
  const hits = FIELD_BLOCKS
    .filter((b) => b.keywords.some((k) => lower.includes(k)))
    .slice(0, MAX_BLOCKS);
  if (!hits.length) return '';
  return `═══ معرفة المجال (رد بيها قصير كخبير بنبرة حضرتك/يا فندم — مش نسخ حرفي إلا جمل ✅، ومفيش وعد بوظيفة) ═══\n${hits
    .map((b) => b.text)
    .join('\n\n')}`;
}
