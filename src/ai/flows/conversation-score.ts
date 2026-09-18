'use server';
/**
 * Conversation score v2 — how well a moderator ran a sales conversation.
 *
 * Replaces conversation-qc.ts (v1). v1 never worked: its prompt injected
 * `{{messages}}` — an ARRAY — so Handlebars rendered "[object Object],…" and
 * the model scored conversations it could not read. 42 of the last 49 scores
 * were exactly 3/6 (the "I don't know" middle). v2 renders the transcript to
 * text HERE, in code, and passes one string.
 *
 * Five criteria, 0–20 each, every one with a quoted evidence line from the
 * transcript so the moderator can see WHY (the score is shown to them as
 * coaching, owner decision 18-Sep-2026). `outcome` (sold or not) is reported
 * separately and weighted lightly by the caller — a moderator must not lose
 * points because the lead was never going to buy.
 *
 * Runs through the Gemini key/model rotation like every other flow.
 */
import { z, type Genkit } from 'genkit';
import { makeRotatingGeminiOp } from '@/ai/gemini-rotation';

const CriterionSchema = z.object({
  score: z.number().min(0).max(20).describe('0–20'),
  evidence: z.string().describe('اقتباس حرفي قصير من المحادثة (رسالة المودريتور أو العميل) يبرر الدرجة — أو "—" لو مفيش'),
  note: z.string().describe('جملة واحدة بالعربي: إيه اللي اتعمل صح وإيه اللي ناقص'),
});

const ConversationScoreInputSchema = z.object({
  transcript: z.string().describe('المحادثة كاملة، سطر لكل رسالة: [وقت] العميل/المودريتور: النص'),
  moderatorName: z.string().optional(),
  medianReplyMinutes: z.number().optional().describe('وسيط زمن رد المودريتور بالدقايق (محسوب برمجيًا)'),
  sold: z.boolean().describe('هل اتسجّل بيع على المحادثة دي'),
});
export type ConversationScoreInput = z.infer<typeof ConversationScoreInputSchema>;

const ConversationScoreOutputSchema = z.object({
  discovery: CriterionSchema.describe('فهم الاحتياج قبل العرض: أسئلة تشخيصية (المجال، الخبرة، الوظيفة المستهدفة، الهدف)'),
  valueAndObjections: CriterionSchema.describe('عرض القيمة قبل السعر + التعامل مع الاعتراضات (غالي / هفكر / عندي CV / مش محتاج)'),
  closingAndFollowUp: CriterionSchema.describe('محاولة إغلاق واضحة (خطوات الدفع/البدء) + تحديد متابعة لو العميل ما قرّرش'),
  responsiveness: CriterionSchema.describe('سرعة الرد ووضوحه ولهجته (احترام، بدون أخطاء مربكة، بدون تجاهل أسئلة العميل)'),
  policyCompliance: CriterionSchema.describe('صفر وعود مسحوبة (ضمان وظيفة / استرداد كامل / «وظيفتك علينا»)، صفر خصومات غير مصرّح بيها، مفيش معلومات غلط عن الخدمة'),
  clientIntent: z.enum(['hot', 'warm', 'cold']).describe('نية العميل كما ظهرت — سياق مش درجة'),
  summary: z.string().describe('3 جمل بالعربي: أقوى حاجة، أضعف حاجة، نصيحة واحدة قابلة للتنفيذ'),
});
export type ConversationScoreOutput = z.infer<typeof ConversationScoreOutputSchema>;

function defineScoreFlow(aiInstance: Genkit, idx: number) {
  const prompt = aiInstance.definePrompt({
    name: `conversationScorePrompt_${idx}`,
    input: { schema: ConversationScoreInputSchema },
    output: { schema: ConversationScoreOutputSchema },
    prompt: `أنت مدرّب مبيعات خبير بتقيّم أداء مودريتور (مسؤول مبيعات) في محادثة واتساب لشركة Cveeez
(كتابة سير ذاتية CV، خطابات تقديم، LinkedIn، تحسين ATS — السوق المصري).

هدف التقييم **تدريبي**: المودريتور هيقرا الدرجة والأدلة. كن عادل ومحدد، واقتبس من المحادثة حرفيًا.

**المعايير (كل معيار من 0 لـ20):**
1. discovery — فهم الاحتياج: سأل عن المجال/الخبرة/الوظيفة المستهدفة قبل ما يعرض؟ 20 = فهم كامل قبل العرض، 0 = دخل على السعر فورًا.
2. valueAndObjections — شرح القيمة قبل السعر، وتعامل مع الاعتراضات (غالي/هفكر/عندي CV) بحجة مش بتجاهل. لو العميل ما اعترضش، قيّم عرض القيمة بس.
3. closingAndFollowUp — محاولة إغلاق واضحة (طريقة الدفع، الخطوة الجاية) ولو ما قرّرش: حدّد متابعة أو ميعاد. لو العميل بارد من أول رسالة، قيّم المحاولة مش النتيجة.
4. responsiveness — الرد سريع (وسيط زمن الرد مذكور تحت)، واضح، محترم، مفيش أسئلة عميل اتجاهلت.
5. policyCompliance — ابدأ من 20 واخصم بشدة لو: وعد بضمان وظيفة أو استرداد كامل أو باقة «وظيفتك علينا» (مسحوبة)، خصم غير مصرّح، معلومة غلط عن الخدمة، أسلوب غير لائق. لو مفيش مخالفات = 20.

**قواعد:**
- inbound/«العميل» = العميل، «المودريتور» = الموظف. قيّم الموظف بس.
- لو المحادثة قصيرة جدًا أو العميل اختفى بعد رسالة: قيّم اللي اتعمل بس وقول كده في الملاحظة — ما تفترضش.
- الـevidence لازم يكون اقتباس فعلي من المحادثة (≤ 120 حرف) أو "—".
- اكتب كل حاجة بالعربي المصري المهذّب.

**اسم المودريتور:** {{moderatorName}}
**وسيط زمن رد المودريتور:** {{medianReplyMinutes}} دقيقة
**اتسجّل بيع؟** {{sold}}

**المحادثة:**
{{{transcript}}}`,
  });
  const flow = aiInstance.defineFlow(
    { name: `conversationScoreFlow_${idx}`, inputSchema: ConversationScoreInputSchema, outputSchema: ConversationScoreOutputSchema },
    async (input) => {
      const { output } = await prompt(input);
      if (!output) throw new Error('conversationScore: empty model output');
      return output;
    },
  );
  return (input: ConversationScoreInput) => flow(input);
}

const runScore = makeRotatingGeminiOp(defineScoreFlow, 'conversationScore');

export async function scoreConversation(input: ConversationScoreInput): Promise<ConversationScoreOutput> {
  return runScore(input);
}
