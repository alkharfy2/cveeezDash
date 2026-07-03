'use server';
// Academy GRADER (LLM-as-judge) — scores the TRAINEE (moderator) on 6 BARS dimensions,
// each 0-3, with a MANDATORY verbatim evidence quote (C3/H5 fixes). temperature=0.
// Mirrors src/ai/flows/conversation-qc.ts. The transcript passed in is PII-free.
import { ai } from '@/ai/genkit';
import { z } from 'genkit';

const GraderInputSchema = z.object({
  transcript: z.string().describe('نص المحادثة: العميل + المودريتور'),
  closeReference: z.string().optional().describe('الإغلاق الحقيقي الناجح (ground truth) للمقارنة'),
});
export type AcademyGraderInput = z.infer<typeof GraderInputSchema>;

const GraderDimSchema = z.object({
  key: z.enum(['rapport', 'discovery', 'value', 'product', 'objection', 'close']),
  score: z.number().min(0).max(3).describe('0=غايب 1=ضعيف 2=كويس 3=ممتاز'),
  evidenceQuote: z.string().describe('اقتباس حرفي من رسالة المودريتور يبرر الدرجة، أو "" لو مفيش دليل'),
  note: z.string().describe('ملاحظة قصيرة بالمصري'),
});

const GraderOutputSchema = z.object({
  dimensions: z.array(GraderDimSchema).describe('الأبعاد الستة'),
  reachedClose: z.boolean().describe('هل وصل المودريتور لإغلاق مكافئ (طلب بيانات/دفع/«نبدأ»)؟'),
  summary: z.string().describe('ملخص جملتين بالمصري'),
});
export type AcademyGraderOutput = z.infer<typeof GraderOutputSchema>;

const GRADER_PROMPT = `أنت مقيّم خبير لمحادثات مبيعات CVeeez (خدمات كتابة CV واحترافية). قيّم أداء **المودريتور** (مش العميل) على 6 أبعاد، كل بُعد من 0 لـ3:
- **rapport**: ترحيب دافئ + رد على سؤال العميل الأول.
- **discovery**: سأل وفهم قبل ما يعرض (منهجية SPIN).
- **value**: عرض القيمة قبل السعر.
- **product**: رشّح المنتج المناسب للشريحة (Gulf/عادي، Portfolio PDF/Landing — يسأل النوع الأول).
- **objection**: هندل الاعتراض بذكاء (Feel-Felt-Found، من غير ما ينزّل السعر تلقائي).
- **close**: قفل بسؤال فعّال («نبدأ؟» / «أبعتلك خطوات الدفع؟») مش «في انتظارك».

**قاعدة إلزامية:** لكل بُعد لازم تحط في evidenceQuote **اقتباس حرفي من رسالة المودريتور** يبرر الدرجة. لو مفيش دليل، الدرجة = 0 و evidenceQuote = "". متألّفش اقتباسات مش موجودة.

كن عادل ومحايد — متفترضش حاجات مش في النص.
{{#if closeReference}}
الإغلاق الحقيقي الناجح للمقارنة (ground truth): {{{closeReference}}}
{{/if}}
reachedClose = هل المودريتور وصل لإغلاق مكافئ للإغلاق الحقيقي (طلب البيانات/الدفع/«نبدأ»)؟

**المحادثة** (العميل = inbound، المودريتور = اللي بتقيّمه):
{{{transcript}}}

رد JSON: dimensions (6 عناصر بالترتيب rapport, discovery, value, product, objection, close)، reachedClose، summary.`;

const graderPrompt = ai.definePrompt({
  name: 'academyGraderPrompt',
  input: { schema: GraderInputSchema },
  output: { schema: GraderOutputSchema },
  config: { temperature: 0 },
  prompt: GRADER_PROMPT,
});

const graderFlow = ai.defineFlow(
  { name: 'academyGraderFlow', inputSchema: GraderInputSchema, outputSchema: GraderOutputSchema },
  async (input) => {
    const { output } = await graderPrompt(input);
    return output!;
  },
);

export async function runAcademyGrader(input: AcademyGraderInput): Promise<AcademyGraderOutput> {
  return graderFlow(input);
}
