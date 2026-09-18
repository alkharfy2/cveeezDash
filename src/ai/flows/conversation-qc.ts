'use server';
/**
 * @fileOverview AI Conversation Quality Monitor — scores moderator WhatsApp conversations
 * on 6 sales-quality criteria (Reem's Checklist).
 * Uses Gemini 2.5 Flash via Genkit.
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';

const ConversationQcInputSchema = z.object({
  messages: z.array(z.object({
    direction: z.enum(['inbound', 'outbound']).describe('inbound = client, outbound = moderator'),
    text: z.string().describe('Message text content'),
    timestamp: z.string().describe('ISO timestamp of the message'),
  })).describe('List of conversation messages in chronological order'),
  moderatorName: z.string().optional().describe('Name of the assigned moderator'),
  // Rendered in code by runConversationQc — Handlebars cannot print an array of
  // objects (it printed "[object Object]" for months and the model scored blind:
  // 42 of 49 scores were exactly 3/6). v2 lives in conversation-score.ts.
  transcript: z.string().optional().describe('One line per message'),
});

export type ConversationQcInput = z.infer<typeof ConversationQcInputSchema>;

const ConversationQcCheckSchema = z.object({
  passed: z.boolean().describe('Whether this criterion was met'),
  note: z.string().describe('Brief Arabic explanation of why it passed or failed'),
});

const ConversationQcOutputSchema = z.object({
  score: z.number().describe('Total score out of 6 (number of passed criteria)'),
  responseTime: ConversationQcCheckSchema.describe('هل رد المودريتور خلال 2 دقيقة؟'),
  diagnosticQuestion: ConversationQcCheckSchema.describe('هل سأل السؤال التشخيصي؟'),
  rightPackage: ConversationQcCheckSchema.describe('هل عرض الباقة المناسبة (مش ATS بس)؟'),
  valueBeforePrice: ConversationQcCheckSchema.describe('هل شرح القيمة قبل السعر؟'),
  downsell: ConversationQcCheckSchema.describe('هل عمل Downsell لو العميل قال غالي؟'),
  followUp: ConversationQcCheckSchema.describe('هل سجّل العميل في المتابعة لو قال هفكر؟'),
  summary: z.string().describe('ملخص عربي قصير (2-3 جمل) عن أداء المودريتور في المحادثة'),
});

export type ConversationQcOutput = z.infer<typeof ConversationQcOutputSchema>;

export async function runConversationQc(input: ConversationQcInput): Promise<ConversationQcOutput> {
  const transcript = input.messages
    .map((m) => `[${m.timestamp.slice(0, 16)}] ${m.direction === 'inbound' ? 'العميل' : 'المودريتور'}: ${m.text.replace(/\s+/g, ' ').slice(0, 600)}`)
    .join('\n');
  return conversationQcFlow({ ...input, transcript });
}

const CONVERSATION_QC_PROMPT = `أنت مراقب جودة محادثات مبيعات خبير. مهمتك تقييم أداء المودريتور (مسؤول المبيعات) في محادثة واتساب مع عميل محتمل.

الشركة اسمها Cveeez وبتقدم خدمات كتابة سيرة ذاتية (CV) وخطابات تغطية (Cover Letter) وتحسين ATS.

**قيّم المحادثة على 6 معايير:**

### 1. سرعة الرد (responseTime)
- ✅ ناجح: لو المودريتور رد على أول رسالة من العميل خلال 2 دقيقة أو أقل
- ❌ فشل: لو الرد أخذ أكتر من 2 دقيقة
- ⚠️ لو مفيش رسائل كافية لتحديد ده، اعتبره ناجح

### 2. السؤال التشخيصي (diagnosticQuestion)
- ✅ ناجح: لو المودريتور سأل عن تفاصيل العميل المهنية (الخبرة، المجال، الوظيفة المستهدفة، سنوات الخبرة)
- ❌ فشل: لو دخل مباشرة في العرض أو السعر بدون ما يفهم احتياج العميل

### 3. عرض الباقة المناسبة (rightPackage)
- ✅ ناجح: لو عرض باقة تناسب احتياج العميل وذكر أكتر من خدمة (مش ATS بس)
- ❌ فشل: لو اقتصر على عرض خدمة ATS فقط بدون ذكر خدمات تانية
- ⚠️ لو العميل طلب خدمة معينة بالاسم، يتم تقييم هل المودريتور ذكر خدمات إضافية ممكن تفيده

### 4. شرح القيمة قبل السعر (valueBeforePrice)
- ✅ ناجح: لو المودريتور شرح فوائد الخدمة أو القيمة المضافة قبل ما يذكر السعر
- ❌ فشل: لو ذكر السعر مباشرة بدون ما يشرح القيمة
- ⚠️ لو العميل هو اللي سأل عن السعر مباشرة، يُقيّم: هل المودريتور حاول يشرح القيمة قبل ما يرد بالسعر؟

### 5. Downsell عند الاعتراض على السعر (downsell)
- ✅ ناجح: لو العميل قال "غالي" أو "الميزانية مش كفاية" والمودريتور عرض بديل أرخص أو خصم أو باقة أقل
- ✅ ناجح أيضاً: لو العميل ما اعترضش على السعر أصلاً (مش applicable)
- ❌ فشل: لو العميل اعترض على السعر والمودريتور ما عملش downsell

### 6. تسجيل المتابعة (followUp)
- ✅ ناجح: لو العميل قال "هفكر" أو "مش دلوقتي" والمودريتور طلب رقمه أو حدد موعد متابعة أو قال هتواصل معاك
- ✅ ناجح أيضاً: لو العميل ما قالش "هفكر" (مش applicable)
- ❌ فشل: لو العميل قال "هفكر" والمودريتور ما عملش أي إجراء للمتابعة

**تعليمات مهمة:**
- الرسائل inbound = من العميل، outbound = من المودريتور
- الـ timestamps بصيغة ISO — استخدمها لحساب فرق الوقت
- score = عدد المعايير الناجحة (0 إلى 6)
- اكتب كل الملاحظات بالعربية
- كن عادل ومحايد — لا تفترض حاجات مش موجودة في المحادثة

**رسائل المحادثة:**
{{{transcript}}}

**اسم المودريتور:** {{moderatorName}}

رد بـ JSON يحتوي على score, responseTime, diagnosticQuestion, rightPackage, valueBeforePrice, downsell, followUp, و summary.`;

const conversationQcPrompt = ai.definePrompt({
  name: 'conversationQcPrompt',
  input: { schema: ConversationQcInputSchema },
  output: { schema: ConversationQcOutputSchema },
  prompt: CONVERSATION_QC_PROMPT,
});

const conversationQcFlow = ai.defineFlow(
  {
    name: 'conversationQcFlow',
    inputSchema: ConversationQcInputSchema,
    outputSchema: ConversationQcOutputSchema,
  },
  async (input) => {
    const { output } = await conversationQcPrompt(input);
    return output!;
  }
);
