'use server';

import { ai } from '@/ai/genkit';
import { z } from 'genkit';

// ====== Classify Client (Hot/Warm/Cold/Urgent) ======

const ClassifyClientInputSchema = z.object({
  conversationHistory: z
    .string()
    .describe('Recent WhatsApp messages between the client and the company.'),
  clientName: z
    .string()
    .optional()
    .describe('Client name if known.'),
  messageCount: z
    .number()
    .optional()
    .describe('Total messages in the conversation.'),
});

export type ClassifyClientInput = z.infer<typeof ClassifyClientInputSchema>;

const ClassifyClientOutputSchema = z.object({
  classification: z
    .enum(['hot', 'warm', 'cold', 'urgent'])
    .describe('Client classification based on purchase intent.'),
  confidence: z
    .number()
    .min(0)
    .max(1)
    .describe('Confidence of the classification (0-1).'),
  reason: z
    .string()
    .describe('Brief Arabic reason for the classification.'),
});

export type ClassifyClientOutput = z.infer<typeof ClassifyClientOutputSchema>;

export async function classifyClient(
  input: ClassifyClientInput
): Promise<ClassifyClientOutput> {
  return classifyClientFlow(input);
}

const classifyClientPrompt = ai.definePrompt({
  name: 'classifyClientPrompt',
  input: { schema: ClassifyClientInputSchema },
  output: { schema: ClassifyClientOutputSchema },
  prompt: `أنت محلل مبيعات خبير لشركة CVeeez المتخصصة في كتابة السير الذاتية والخدمات المهنية في مصر.

مهمتك: تصنيف العميل بناءً على المحادثة التالية.

التصنيفات:
- **hot** (ساخن): جاد في الشراء — يسأل عن الأسعار مباشرة، يريد خطوات الدفع، يطلب بدء العمل، يسأل عن المدة
- **warm** (دافئ): مهتم ولكن لم يقرر — يستفسر عن الخدمات، يقارن خيارات، يقول "هفكر" أو "هتواصل لاحقاً"
- **cold** (بارد): غير مهتم — سؤال عام فقط، لا يرد على تفاصيل الخدمة، رسالة واحدة فقط بدون متابعة
- **urgent** (عاجل): يحتاج الخدمة فوراً — يذكر مقابلة عمل قريبة، deadline، "محتاج بسرعة"، "النهارده"

قواعد:
1. ركّز على آخر 3-5 رسائل للعميل (مش ردود الشركة)
2. لو العميل سأل عن السعر → على الأقل warm
3. لو العميل طلب الدفع أو المباشرة → hot
4. لو العميل ذكر وقت ضيق → urgent
5. لو فيه رسالة واحدة بس (تحية فقط) → cold
6. السبب لازم يكون بالعربي وموجز (جملة واحدة)

{{#if clientName}}
اسم العميل: {{{clientName}}}
{{/if}}

عدد الرسائل: {{messageCount}}

المحادثة:
{{{conversationHistory}}}

صنّف العميل مع السبب والثقة.`,
});

const classifyClientFlow = ai.defineFlow(
  {
    name: 'classifyClientFlow',
    inputSchema: ClassifyClientInputSchema,
    outputSchema: ClassifyClientOutputSchema,
  },
  async (input) => {
    const { output } = await classifyClientPrompt(input);
    return output!;
  }
);
