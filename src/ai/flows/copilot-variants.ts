'use server';

import { ai } from '@/ai/genkit';
import { z, type Genkit } from 'genkit';
import { makeRotatingGeminiOp } from '@/ai/gemini-rotation';
import { generateGroqReply } from '@/lib/ai-fallback';
import { PAYMENT_BLOCK, PRICING_BLOCK } from '@/lib/pricing-config';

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

${PRICING_BLOCK}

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

const VALUE_RULES = `═══ أسلوب الرد: 🟡 ترشيح + سعر (Value-Based) ═══
الهدف: رشّح النوع المناسب لمجال العميل + قول السعر المناسب بسيط مع الـ Cover Letter المجاني + سؤال إغلاق ناعم.

قواعد صارمة:
- جملة أو اتنين قصيرين (≤35 كلمة)، مهذب (حضرتك/يا فندم)
- رشّح النوع المناسب بثقة (ATS أو Standard) حسب مجال العميل
- قول السعر المناسب لطلبه بس في سطر واحد — مش قائمة الأسعار كلها، ومن غير anchoring (ممنوع "عادي كذا بس لحضرتك")
- ممنوع أرقام إحصائية مخترعة (زي "70%" أو "3x" أو "95%") وممنوع وعود مضمونة
- اختم بسؤال إغلاق ناعم

أمثلة جيدة:
- "ارشحلك CV ATS يا أحمد، ده الأنسب لمجالك. CV Ats 250 ج + Cover letter مجاني. تحب نبدأ؟"
- "لمجال حضرتك الـ Standard هيكون مناسب يا فاطمة، بـ 200 ج + Cover letter مجاني. تحب نبدأ فيه؟"`;

const CLOSING_RULES = `═══ أسلوب الرد: 🔴 إغلاق ناعم (Commitment) ═══
الهدف: خطوة تالية واضحة تبدأ الشغل، من غير أي ضغط. للعميل اللي مبدي نية شراء واضحة.

قواعد صارمة:
- جملة أو اتنين قصيرين (≤35 كلمة)، مهذب (حضرتك/يا فندم)، استخدم اسم العميل لو معروف
- وضّح إن الدفع هو اللي بيبدأ الشغل: "في انتظار اسكرين الدفع عشان نبدأ"
- اعرض الدفع 50% قبل و50% بعد لو العميل متردد
- ممنوع ندرة مصطنعة ("بنحجزلك المكان"، "آخر أماكن")، وممنوع تكرار السعر أو إعادة عرض الباقات
- نبرة هادئة دافئة — مش مبالغة احتفالية

أمثلة جيدة:
- "تمام يا أحمد، جاهزين نبدأ. هبعتلك طريقة الدفع دلوقتي، وفي انتظار الاسكرين عشان نبدأ ع طول."
- "متاح دفع 50% قبل و50% بعد الاستلام يا فندم، تحب نبدأ كده؟"
- "تمام، التسليم خلال 24 ساعة من تأكيد الدفع 🩵"`;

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

// ── Combined variant generation ──────────────────────────────────────────────
// The 3 styles above used to fire as 3 separate Gemini calls per Co-Pilot click,
// each re-sending the SAME large header (full pricing+payment ~2k tokens) and the
// SAME enriched context (20-msg history + examples + RAG + profile). That tripled
// the input-token cost for one suggestion request. This single call sends the
// header + context ONCE and returns all three styles, cutting input tokens ~66%.
const AllVariantsOutputSchema = z.object({
  warm: z.string().describe('الرد الدافئ (Discovery) حسب قواعد الأسلوب الدافئ'),
  value: z.string().describe('الرد بالقيمة + السعر حسب قواعد أسلوب القيمة'),
  closing: z.string().describe('رد الإغلاق المباشر حسب قواعد أسلوب الإغلاق'),
});

export type AllVariantsOutput = z.infer<typeof AllVariantsOutputSchema>;

function defineAllVariantsFlow(aiInstance: Genkit, idx: number) {
  const prompt = aiInstance.definePrompt({
    name: `copilotAllVariants_${idx}`,
    input: { schema: VariantInputSchema },
    output: { schema: AllVariantsOutputSchema },
    prompt: `${SHARED_HEADER}

${WARM_RULES}

${VALUE_RULES}

${CLOSING_RULES}

${SHARED_CONTEXT_TEMPLATE}

اكتب ثلاث ردود مختلفة لنفس آخر رسالة من العميل، كل واحد يلتزم بقواعد أسلوبه:
- warm: الرد الدافئ (Discovery) — طبّق قواعد "🟢 دافئ"
- value: الرد بالقيمة + السعر — طبّق قواعد "🟡 قيمة + سعر"
- closing: رد الإغلاق المباشر — طبّق قواعد "🔴 إغلاق مباشر"`,
  });
  const flow = aiInstance.defineFlow(
    { name: `copilotAllVariantsFlow_${idx}`, inputSchema: VariantInputSchema, outputSchema: AllVariantsOutputSchema },
    async (input) => {
      const { output } = await prompt(input);
      return output!;
    }
  );
  return (input: VariantInput) => flow(input);
}

// Per-key + model-fallback rotating runner so a 503/quota on the primary model
// doesn't fail the suggestion — it tries every key, then the lite fallback model.
const runAllVariants = makeRotatingGeminiOp(defineAllVariantsFlow, 'copilotVariants');

// ── Free Groq fallback ───────────────────────────────────────────────────────
// When EVERY Gemini key is out of quota (billing depleted → 429 RESOURCE_EXHAUSTED)
// the rotating runner throws and Co-Pilot used to die. Groq has generous free
// limits, so we re-issue the same 3-style request through it (JSON mode) and keep
// suggestions working at $0. Reuses the shared `generateGroqReply` helper.

// Plain-text render of the Handlebars context template (no Genkit on the Groq path).
function renderContext(input: VariantInput): string {
  const parts: string[] = [];
  if (input.clientName) parts.push(`اسم العميل: ${input.clientName}`);
  if (input.extractedInfo) parts.push(`بيانات مستخرجة:\n${input.extractedInfo}`);
  if (input.socialProof) parts.push(`Social Proof جاهز: ${input.socialProof}`);
  if (input.customInstructions)
    parts.push(`=== تعليمات الإدارة ===\n${input.customInstructions}\n=== نهاية ===`);
  if (input.starredExamples)
    parts.push(`=== أمثلة من ردود ناجحة ===\n${input.starredExamples}\n=== نهاية ===`);
  if (input.conversationHistory)
    parts.push(`=== المحادثة السابقة ===\n${input.conversationHistory}\n=== نهاية ===`);
  parts.push(`آخر رسالة من العميل:\n${input.clientMessage}`);
  return parts.join('\n');
}

const GROQ_SYSTEM = `${SHARED_HEADER}

${WARM_RULES}

${VALUE_RULES}

${CLOSING_RULES}

أرجع ردك حصراً كـ JSON object بالشكل: {"warm": "...", "value": "...", "closing": "..."} بدون أي نص قبله أو بعده.
- warm: الرد الدافئ (Discovery) — طبّق قواعد "🟢 دافئ"
- value: الرد بالقيمة + السعر — طبّق قواعد "🟡 قيمة + سعر"
- closing: رد الإغلاق المباشر — طبّق قواعد "🔴 إغلاق مباشر"`;

async function generateAllVariantsViaGroq(input: VariantInput): Promise<AllVariantsOutput | null> {
  const reply = await generateGroqReply({
    system: GROQ_SYSTEM,
    user: renderContext(input),
    json: true,
    maxTokens: 1000,
    temperature: 0.6,
  });
  if (!reply) return null;
  try {
    const parsed = JSON.parse(reply.text) as Record<string, unknown>;
    const out = {
      warm: String(parsed.warm ?? ''),
      value: String(parsed.value ?? ''),
      closing: String(parsed.closing ?? ''),
    };
    if (!out.warm && !out.value && !out.closing) return null;
    return AllVariantsOutputSchema.parse(out);
  } catch {
    return null;
  }
}

export async function generateAllVariants(input: VariantInput): Promise<AllVariantsOutput> {
  try {
    return await runAllVariants(input);
  } catch (err) {
    // Every Gemini key failed (quota/down) → fall through to free Groq.
    const groq = await generateAllVariantsViaGroq(input);
    if (groq) return groq;
    // Both engines failed → rethrow so the route maps quota errors to 429.
    throw err;
  }
}
