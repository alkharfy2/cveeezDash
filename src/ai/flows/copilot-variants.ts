'use server';

import { ai } from '@/ai/genkit';
import { z } from 'genkit';
import { PAYMENT_BLOCK } from '@/lib/pricing-config';

const VariantInputSchema = z.object({
  clientMessage: z.string().describe('The latest message from the client.'),
  conversationHistory: z.string().optional(),
  clientName: z.string().optional(),
  customInstructions: z.string().optional(),
  starredExamples: z.string().optional(),
  socialProof: z.string().optional(),
  extractedInfo: z.string().optional(),
});

const VariantOutputSchema = z.object({
  reply: z.string().describe('The suggested reply in Egyptian Arabic.'),
});

export type VariantInput = z.infer<typeof VariantInputSchema>;
export type VariantOutput = z.infer<typeof VariantOutputSchema>;

const SHARED_HEADER = `أنت مساعد مبيعات لشركة CVeeez المصرية المتخصصة في كتابة السير الذاتية.

خدمات الشركة + الأسعار الرسمية:
- CV ATS + Cover Letter: لغة واحدة 250ج · لغتين 450ج · لغة مختلفة 400ج · خبرات كبيرة 500ج
- Standard CV: لغة واحدة 200ج · لغتين 350ج · لغة مختلفة 350ج · خبرات كبيرة 500ج
- بورتفوليو: شخصي 1000ج · شركة 2000ج
- لينكدإن: حساب شخصي 500ج · صفحة شركة 2000ج
- تنسيق 10 مواقع توظيف: 700ج
- Europass (تنسيق أوروبي): 500ج
- تعديل سيرة موجودة (مش إنشاء من الصفر): 150ج
- سيرة الخليج: 500ج — مزدوجة اللغة (عربي + إنجليزي في نفس الصفحة)، للسوق السعودي

طرق الدفع الرسمية (لو العميل جاهز يدفع ابعتها كما هي — ممنوع اختراع أي رقم):
${PAYMENT_BLOCK}

قواعد عامة:
- اكتب بالعربي المصري العامي
- ممنوع الكذب (سعر خارج النطاق، ضمان وظيفة، عروض وهمية)
- احترم لغة العميل (عربي/إنجليزي/خليط)
- لو فيه اسم العميل، استخدمه طبيعياً مرة واحدة
- ممنوع تكرار الترحيب لو المحادثة مكملة`;

const SHARED_CONTEXT_TEMPLATE = `{{#if clientName}}
اسم العميل: {{{clientName}}}
{{/if}}
{{#if extractedInfo}}
بيانات مستخرجة:
{{{extractedInfo}}}
{{/if}}
{{#if socialProof}}
Social Proof جاهز: {{{socialProof}}}
{{/if}}
{{#if customInstructions}}
=== تعليمات الإدارة ===
{{{customInstructions}}}
=== نهاية ===
{{/if}}
{{#if starredExamples}}
=== أمثلة من ردود ناجحة ===
{{{starredExamples}}}
=== نهاية ===
{{/if}}
{{#if conversationHistory}}
=== المحادثة السابقة ===
{{{conversationHistory}}}
=== نهاية ===
{{/if}}
آخر رسالة من العميل:
{{{clientMessage}}}`;

const WARM_RULES = `═══ أسلوب الرد: 🟢 دافئ (Discovery) ═══
الهدف: بناء علاقة + سؤال تشخيصي. مفيش ضغط. مفيش سعر.

قواعد صارمة:
- جملة أو جملتين بحد أقصى (≤25 كلمة)
- اسأل سؤال واحد محدد لفهم احتياج العميل (مجاله، خبرته، هدفه)
- نبرة ودودة + emoji واحد كحد أقصى
- ممنوع تذكر السعر أو الباقات في الرد ده
- ممنوع طلب التزام أو ضغط

أمثلة جيدة:
- "أهلاً يا أحمد 🙌 تحب نساعدك في CV جديد ولا تحسين CV موجود؟"
- "تمام، عشان أرشحلك الأنسب — إيه المجال اللي بتستهدفه؟"
- "فاطمة، إنتي خريجة جديدة ولا عندك خبرة سنين؟"`;

const VALUE_RULES = `═══ أسلوب الرد: 🟡 قيمة + سعر (Value-Based) ═══
الهدف: اعرض الفايدة الملموسة + السعر بـ HIGH→LOW Anchoring + سؤال إغلاق.

قواعد صارمة:
- ٢-٣ جمل (≤50 كلمة)
- ابدأ بفايدة محددة وملموسة (مش "هتلاقي شغل" — لكن "ATS بيرفع فرصة قبولك 70%")
- اعرض السعر بترتيب HIGH→LOW (الباقة الكاملة أولاً، بعدها الأقل)
- اختم بسؤال إغلاق محدد
- ممنوع وعود مضمونة (وظيفة مضمونة، مؤكد القبول)
- استخدم social proof لو متاح في السياق

أمثلة جيدة:
- "أحمد، CV متوافق ATS بيخلي فرصتك تخطي فلتر التوظيف الأوتوماتيكي 3x. عندنا الباقة الكاملة (CV + Cover Letter + LinkedIn) بـ 450ج، أو ATS لوحدها بـ 250ج. تحب نبدأ بإيه؟"
- "فاطمة، ميزة باقة Standard إنها بتجمع التصميم الاحترافي + التوافق مع ATS. الباقة الكاملة 400ج، أو نسخة أساسية 200ج. أبعتلك التفاصيل دلوقتي؟"`;

const CLOSING_RULES = `═══ أسلوب الرد: 🔴 إغلاق مباشر (Commitment) ═══
الهدف: اطلب التزام فوري + خطوة تالية محددة. للعميل اللي مبدي نية شراء واضحة.

قواعد صارمة:
- ٢ جملة بحد أقصى (≤40 كلمة)
- استخدم اسم العميل لو معروف
- اطلب خطوة محددة وقابلة للتنفيذ فوراً (ابعت CV، ابعت رابط، اختار الباقة)
- نبرة احتفالية لو العميل قال "هبدأ" أو "موافق"
- لو فيه استعجال حقيقي (نهاية يوم، باقة محدودة فعلاً)، استخدمه — ممنوع ندرة مزيفة
- ممنوع: أسئلة Discovery، تكرار السعر، إعادة عرض الباقات

أمثلة جيدة:
- "تمام يا أحمد 🎉 جاهزين نبدأ. ابعتلي CV الحالية أو رابط لينكدإن، وهبعتلك رابط الدفع فوراً."
- "فاطمة، بنحجزلك المكان دلوقتي. تحب الباقة الأساسية ولا الكاملة؟"
- "ممتاز! ابعتلي اسم وظيفتك المستهدفة + المجال، ونبدأ شغل النهارده."`;

const warmPrompt = ai.definePrompt({
  name: 'copilotWarmVariant',
  input: { schema: VariantInputSchema },
  output: { schema: VariantOutputSchema },
  prompt: `${SHARED_HEADER}\n\n${WARM_RULES}\n\n${SHARED_CONTEXT_TEMPLATE}\n\nاكتب الرد الدافئ:`,
});

const valuePrompt = ai.definePrompt({
  name: 'copilotValueVariant',
  input: { schema: VariantInputSchema },
  output: { schema: VariantOutputSchema },
  prompt: `${SHARED_HEADER}\n\n${VALUE_RULES}\n\n${SHARED_CONTEXT_TEMPLATE}\n\nاكتب الرد بالقيمة:`,
});

const closingPrompt = ai.definePrompt({
  name: 'copilotClosingVariant',
  input: { schema: VariantInputSchema },
  output: { schema: VariantOutputSchema },
  prompt: `${SHARED_HEADER}\n\n${CLOSING_RULES}\n\n${SHARED_CONTEXT_TEMPLATE}\n\nاكتب رد الإغلاق:`,
});

const warmFlow = ai.defineFlow(
  { name: 'copilotWarmFlow', inputSchema: VariantInputSchema, outputSchema: VariantOutputSchema },
  async (input) => {
    const { output } = await warmPrompt(input);
    return output!;
  }
);

const valueFlow = ai.defineFlow(
  { name: 'copilotValueFlow', inputSchema: VariantInputSchema, outputSchema: VariantOutputSchema },
  async (input) => {
    const { output } = await valuePrompt(input);
    return output!;
  }
);

const closingFlow = ai.defineFlow(
  { name: 'copilotClosingFlow', inputSchema: VariantInputSchema, outputSchema: VariantOutputSchema },
  async (input) => {
    const { output } = await closingPrompt(input);
    return output!;
  }
);

export async function generateWarmVariant(input: VariantInput): Promise<VariantOutput> {
  return warmFlow(input);
}

export async function generateValueVariant(input: VariantInput): Promise<VariantOutput> {
  return valueFlow(input);
}

export async function generateClosingVariant(input: VariantInput): Promise<VariantOutput> {
  return closingFlow(input);
}
