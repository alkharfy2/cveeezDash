# موديول جاهز للتوصيل — `field-knowledge.ts`

> نسخة من نمط [`src/lib/linkedin-knowledge.ts`](../../src/lib/linkedin-knowledge.ts) (keyword-gated = صفر توكنز لو مفيش تطابق).
> **إزاي توصّلها (Flip):** انسخ الكود تحت في ملف جديد `src/lib/field-knowledge.ts`، وبعدها احقن ناتجه في برومبت الـ AI
> **بس** جنب `getLinkedInKnowledge(...)` (في `buildFallbackSystemPrompt` و/أو قبل استدعاء `generateAutoReply`، أو في `ai-handler`).
> **قواعد ثابتة داخل الكود:** ❌ مفيش سعر (السعر من `pricing-config.ts`) · ❌ مفيش وعد بوظيفة · نبرة حضرتك/يا فندم.

```ts
/**
 * Field / domain expertise for the sales AI — keyword-gated so each block is
 * injected ONLY when the client's message asks about that topic (zero token cost
 * otherwise). Same pattern as linkedin-knowledge.ts.
 *
 * Source: CVeeez moderator training — File 1 (الأساس) + الدليل الشامل (ردود الخبير).
 * Rules baked in: NO prices here (prices live in pricing-config.ts), NO job guarantee,
 * warm Egyptian tone (حضرتك/يا فندم). Blocks are references for the model to paraphrase
 * short — not verbatim paragraphs (except the pre-written ✅ lines).
 */

interface FieldBlock {
  keywords: string[];
  text: string;
}

const FIELD_BLOCKS: FieldBlock[] = [
  // A — يعني إيه ATS / ليه الشركات مبتردش
  {
    keywords: ['ats', 'اي تي اس', 'نظام الفلترة', 'فلتر', 'بيترمي', 'بيتفلتر', 'أنظمة التوظيف', 'الماكينة بتقرا'],
    text: `عن الـ ATS: نظام الشركات الكبيرة بتفرز بيه آلاف الـ CVs آلياً قبل ما بني آدم يشوفها، وبيدّي كل CV سكور حسب الكلمات المفتاحية. معظم الـ CVs بتترفض آلياً — حتى لو الشخص كفء — لأنها بطريقة النظام مش بيقراها (جداول/أعمدة/صور/كلمات مجال ناقصة). إحنا بنكتبه بطريقة النظام بيقراها 100% + نستخرج الكلمات الصح لمجال العميل، فيعدّي الفلتر ويوصل لـ HR فعلاً.
لو العميل قال "أقدر أعمله ببلاش/قالب مجاني": الرد الجاهز = "القوالب المجانية حلوة للعين بس النظام الآلي مش بيعرف يقراها فبترمي في الأول. إحنا بنعمل CV يعدّي النظام ويوصل لموظف التوظيف — الفرق مش في الشكل، الفرق إنه يوصل أصلاً 🩵".`,
  },
  // B — الـ HR بيبص على إيه / ليه CV بيتترفض
  {
    keywords: ['قدمت', 'محدش رد', 'مفيش رد', 'اترفض', 'مرفوض', 'مبقبلوش', 'مش بيجيلي رد', '6 ثواني', 'ست ثواني'],
    text: `عن قراءة الـ HR: موظف التوظيف بياخد 6-7 ثواني بس أول نظرة على الـ CV. أشهر أسباب الرفض: أخطاء لغوية، تنسيق عشوائي، مهام بدل إنجازات، معلومات مش مرتبطة بالوظيفة. القاعدة: "إنجازات مش مهام" — "حسّنت الأداء 30%" أقوى بكتير من "مسؤول عن الأداء"، وإحنا بنطلّع الأرقام دي من خبرة العميل.
لو محبط (قدّمت كتير ومحدش رد): الرد الجاهز = "فاهم حضرتك وده محبط فعلاً. المشكلة غالباً مش فيك — الـ CV بيترمي في الفلتر الآلي قبل ما حد يشوفه. خلّينا نظبّطه يوصل لـ HR 🩵". لو قلقان من ضعف خبرته: "متقلقش خالص — هنبرز مهاراتك ونحوّل خبرتك لإنجازات بأرقام تلفت الـ HR".`,
  },
  // C — الفرق بين الأنواع + ATS ولا Standard
  {
    keywords: ['الفرق بين', 'ايه الفرق', 'resume', 'ريزوميه', 'cover letter', 'كفر ليتر', 'standard', 'ريزيوم', 'بورتفوليو ايه', '200 و250', '200 و 250'],
    text: `الفروق باختصار: CV = ملف مفصّل للتقديم (الأشيع في مصر والخليج). Resume = نسخة مختصرة (شائعة في أمريكا). Cover Letter = خطاب "ليه أنا مناسب للوظيفة دي" وبيتشمل مع باقات الـ ATS. LinkedIn = ملف أونلاين بيخلّي الشركات تلاقيك هي (بيشتغل 24 ساعة). Portfolio = معرض أعمال بصري للمجالات الإبداعية/التقنية.
الفرق بين ATS و Standard: الـ Standard تصميم أنيق بألوان وصورة للشركات الصغيرة/المتوسطة؛ الـ ATS مصمّم يعدّي أنظمة الفلترة بتاعة الشركات الكبيرة وبيشمل Cover Letter. (الأسعار من pricing-config — متخترعش رقم.)
❗لو الكلام عن Portfolio: اسأل الأول "PDF تبعته للشركات ولا Landing Page صفحة ويب برابط شخصي؟" قبل أي سعر.`,
  },
  // D — الخليج / أوروبا / السفر
  {
    keywords: ['السعودية', 'الخليج', 'الرياض', 'جدة', 'جده', 'الامارات', 'دبي', 'قطر', 'الكويت', 'europass', 'ابتعاث', 'شركة اجنبية', 'remote', 'ريموت'],
    text: `منتج لكل سوق: Gulf CV = مزدوجة اللغة (عربي+إنجليزي في نفس الصفحة side-by-side) للسوق السعودي/الخليجي — مش ترجمة، تنسيق مخصوص عشان الـ HR يقرا باللغتين. Europass = التنسيق المعتمد رسمياً في أوروبا (كتير شركات ومنح بتطلبه). شغل remote/شركة أجنبية = محتاج CV إنجليزي قوي + LinkedIn محترف.
الرد الجاهز أول ما يقول السعودية/الخليج: "سوق الخليج له مواصفات خاصة — بنعملك Gulf CV مزدوج اللغة في نفس الصفحة، ده اللي بيخلّيك تتقبل أسرع 🩵".`,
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
    .slice(0, MAX_BLOCKS)
    .map((b) => b.text);
  if (!hits.length) return '';
  return `═══ معرفة المجال (استخدمها كمرجع ورد قصير بنبرة حضرتك/يا فندم — مش نسخ حرفي، ومفيش وعد بوظيفة) ═══\n${hits.join('\n\n')}`;
}
```

## نقطة الحقن المقترحة

في نفس الأماكن اللي بتستخدم `getLinkedInKnowledge`:
- **`buildFallbackSystemPrompt`** (في `whatsapp-ai.ts`) — ضيف `getFieldKnowledge(input.clientMessage)` للـ array لو رجّع نص.
- **البرومبت الأساسي** — مرّر ناتجه في متغيّر جديد (زي `socialProof`) أو ضمّه لـ `customInstructions` المؤقتة قبل الاستدعاء.
- **الأرخص:** الأسئلة الثابتة (يعني إيه ATS / ليه أدفع / مضمون شغل / الفرق بين 200 و250) → حطّها في `FAQ_BANK` (رد فوري بدون LLM) بدل ما تحقنها للموديل. شوف `field-knowledge.md` §"ردود الخبير الجاهزة".

## تحقّق سريع

- الموديول self-contained (مفيش imports) → مايكسرش `tsc`.
- بيرجّع `''` لو مفيش تطابق → صفر توكنز في المحادثة العادية.
- مفيش سعر ولا وعد بوظيفة جوّه → متوافق مع مصدر الحقيقة والشخصية.
