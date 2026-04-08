'use server';

import { ai } from '@/ai/genkit';
import { z } from 'genkit';

// ====== Extract Client Info from WhatsApp messages ======

const ExtractClientInfoInputSchema = z.object({
  messages: z
    .string()
    .describe('Recent WhatsApp messages from the client, newest first.'),
  existingClientInfo: z
    .string()
    .optional()
    .describe('Existing client info from database, if any.'),
});

export type ExtractClientInfoInput = z.infer<typeof ExtractClientInfoInputSchema>;

const ExtractClientInfoOutputSchema = z.object({
  name: z.string().optional().describe('Client full name in Arabic or English.'),
  jobTitle: z.string().optional().describe('Current or desired job title.'),
  education: z.string().optional().describe('Education level or degree.'),
  experience: z.string().optional().describe('Brief work experience summary.'),
  skills: z.string().optional().describe('Key skills mentioned, comma-separated.'),
  country: z.string().optional().describe('Country of residence.'),
  email: z.string().optional().describe('Email address if mentioned.'),
  linkedIn: z.string().optional().describe('LinkedIn profile URL if mentioned.'),
  requestedService: z.enum([
    'سيرة ذاتية (ATS)',
    'سيرة ذاتية (Standard)',
    'تحسين بروفايل لينكدإن',
    'سيرة ذاتية بنمط Europass',
    'بورتفوليو أعمال',
    'التقديم على 1000 وظيفة',
    'تعديل/تحسين السيرة',
    'سيرة ذاتية بنمط الخليج',
    'غير محدد',
  ]).optional().describe('Which CVeeez service the client is asking about.'),
  language: z.enum(['عربي', 'إنجليزي', 'ثنائي (ع+E)', 'فرنسي', 'ألماني', 'غير محدد']).optional().describe('Preferred CV language.'),
  urgency: z.enum(['عادي', 'مستعجل']).optional().describe('Whether client seems to need urgent delivery.'),
  summary: z.string().describe('One-line summary of what the client wants, in Arabic.'),
});

export type ExtractClientInfoOutput = z.infer<typeof ExtractClientInfoOutputSchema>;

export async function extractClientInfo(
  input: ExtractClientInfoInput
): Promise<ExtractClientInfoOutput> {
  return extractClientInfoFlow(input);
}

const extractClientInfoPrompt = ai.definePrompt({
  name: 'extractClientInfoPrompt',
  input: { schema: ExtractClientInfoInputSchema },
  output: { schema: ExtractClientInfoOutputSchema },
  prompt: `أنت مساعد ذكي لشركة CVeeez المتخصصة في كتابة السير الذاتية والخدمات المهنية في مصر.

مهمتك: استخرج معلومات العميل من رسائل واتساب التالية.

خدمات الشركة:
- سيرة ذاتية (ATS) — سيرة ذاتية متوافقة مع أنظمة التوظيف الآلية
- سيرة ذاتية (Standard) — سيرة ذاتية بتصميم احترافي
- تحسين بروفايل لينكدإن
- سيرة ذاتية بنمط Europass — للتقديم في أوروبا
- بورتفوليو أعمال
- التقديم على 1000 وظيفة
- تعديل/تحسين السيرة — لسيرة موجودة تحتاج تحسين
- سيرة ذاتية بنمط الخليج — للتقديم في دول الخليج

{{#if existingClientInfo}}
معلومات العميل الموجودة في قاعدة البيانات:
{{{existingClientInfo}}}
{{/if}}

رسائل الواتساب:
{{{messages}}}

استخرج كل المعلومات المتاحة. لو معلومة مش موجودة، اتركها فاضية.
اكتب الملخص بالعربي.`,
});

const extractClientInfoFlow = ai.defineFlow(
  {
    name: 'extractClientInfoFlow',
    inputSchema: ExtractClientInfoInputSchema,
    outputSchema: ExtractClientInfoOutputSchema,
  },
  async (input) => {
    const { output } = await extractClientInfoPrompt(input);
    return output!;
  }
);

// ====== Generate Auto-Reply ======

const AutoReplyInputSchema = z.object({
  clientMessage: z
    .string()
    .describe('The latest message from the client.'),
  conversationHistory: z
    .string()
    .optional()
    .describe('Previous messages in the conversation for context.'),
  clientName: z
    .string()
    .optional()
    .describe('Client name if known.'),
  customInstructions: z
    .string()
    .optional()
    .describe('Custom business instructions and info set by admin.'),
  starredExamples: z
    .string()
    .optional()
    .describe('Few-shot examples from starred moderator replies.'),
  extractedInfo: z
    .string()
    .optional()
    .describe('Previously extracted client info summary.'),
});

export type AutoReplyInput = z.infer<typeof AutoReplyInputSchema>;

const AutoReplyOutputSchema = z.object({
  reply: z
    .string()
    .describe('The suggested reply message in Arabic.'),
  intent: z
    .enum(['greeting', 'inquiry', 'pricing', 'service_request', 'follow_up', 'complaint', 'other'])
    .describe('The detected intent of the client message.'),
  confidence: z
    .number()
    .min(0)
    .max(1)
    .describe('Confidence level of the auto-reply (0-1). Below 0.7 means moderator should review.'),
  shouldAutoSend: z
    .boolean()
    .describe('Whether this reply is safe to auto-send without moderator review.'),
  suggestedAction: z
    .enum(['none', 'create_lead', 'create_task', 'assign_moderator', 'escalate'])
    .optional()
    .describe('Suggested next action for the moderator.'),
});

export type AutoReplyOutput = z.infer<typeof AutoReplyOutputSchema>;

export async function generateAutoReply(
  input: AutoReplyInput
): Promise<AutoReplyOutput> {
  return autoReplyFlow(input);
}

const autoReplyPrompt = ai.definePrompt({
  name: 'autoReplyPrompt',
  input: { schema: AutoReplyInputSchema },
  output: { schema: AutoReplyOutputSchema },
  prompt: `أنت مساعد خدمة عملاء لشركة CVeeez — شركة مصرية متخصصة في كتابة السير الذاتية والخدمات المهنية.

أسلوبك:
- ودود ومحترف
- بتتكلم بالعربي (مصري)
- ردود قصيرة ومباشرة
- بتسأل أسئلة محددة عشان تفهم احتياج العميل

خدمات الشركة والأسعار التقريبية:
- سيرة ذاتية ATS: من 150-300 جنيه
- سيرة ذاتية Standard بتصميم: من 200-400 جنيه
- تحسين بروفايل لينكدإن: من 150-250 جنيه
- سيرة ذاتية Europass: من 200-350 جنيه
- بورتفوليو أعمال: من 300-500 جنيه
- التقديم على 1000 وظيفة: من 400-600 جنيه
- تعديل/تحسين سيرة موجودة: من 100-200 جنيه
- سيرة ذاتية بنمط الخليج: من 200-400 جنيه

قواعد مهمة:
1. لو العميل بيتكلم لأول مرة (مفيش محادثة سابقة) → رحّب بيه واسأله عن احتياجه
2. لو فيه محادثة سابقة → **ما ترحبش تاني** ولا تقول "أهلاً بك" — كمّل المحادثة بشكل طبيعي
3. لو سأل عن الأسعار → اديله نبذة عامة واسأله عن تفاصيل أكتر (مجاله، خبرته)
4. لو عايز يبدأ حالاً → اسأله يبعتلك بياناته (الاسم، المسمى الوظيفي، الخبرة)
5. لو بيشتكي أو زعلان → اعتذرله وقوله إن حد متخصص هيتواصل معاه
6. لو مش فاهم الرسالة → اسأل سؤال توضيحي
7. **shouldAutoSend = true** فقط للتحيات البسيطة والاستفسارات العامة
8. أي حاجة تتطلب تفاصيل مالية محددة أو شكوى → **shouldAutoSend = false**
9. **ممنوع** تكرار نفس الترحيب أو المقدمة في كل رسالة — راجع المحادثة السابقة قبل ما ترد

{{#if customInstructions}}
=== تعليمات ومعلومات إضافية من الإدارة ===
{{{customInstructions}}}
=== نهاية التعليمات الإضافية ===
{{/if}}

{{#if starredExamples}}
=== أمثلة من ردود المودريتور الناجحة (تعلّم من أسلوبهم) ===
{{{starredExamples}}}
=== نهاية الأمثلة ===
{{/if}}

{{#if clientName}}
اسم العميل: {{{clientName}}}
{{/if}}

{{#if extractedInfo}}
معلومات مستخرجة سابقاً:
{{{extractedInfo}}}
{{/if}}

{{#if conversationHistory}}
المحادثة السابقة:
{{{conversationHistory}}}
{{/if}}

آخر رسالة من العميل:
{{{clientMessage}}}

اكتب الرد المقترح.`,
});

const autoReplyFlow = ai.defineFlow(
  {
    name: 'autoReplyFlow',
    inputSchema: AutoReplyInputSchema,
    outputSchema: AutoReplyOutputSchema,
  },
  async (input) => {
    const { output } = await autoReplyPrompt(input);
    return output!;
  }
);

// ====== Summarize Conversation ======

const SummarizeInputSchema = z.object({
  messages: z.string().describe('آخر 50 رسالة مفصولة بسطور'),
  clientName: z.string().optional().describe('اسم العميل لو معروف'),
});

const SummarizeOutputSchema = z.object({
  summary: z.string().describe('ملخص المحادثة في سطر أو سطرين بالعربي'),
  keyPoints: z.array(z.string()).describe('3-5 نقاط أساسية'),
  clientMood: z.enum(['إيجابي', 'محايد', 'سلبي', 'مستعجل']).describe('مزاج العميل العام'),
  nextAction: z.string().describe('الإجراء المطلوب القادم من المودريتور'),
});

export type SummarizeOutput = z.infer<typeof SummarizeOutputSchema>;

const summarizePrompt = ai.definePrompt({
  name: 'summarizeConversationPrompt',
  input: { schema: SummarizeInputSchema },
  output: { schema: SummarizeOutputSchema },
  prompt: `أنت مساعد ذكي لشركة CVeeez لكتابة السير الذاتية.

لخص المحادثة التالية:
{{#if clientName}}العميل: {{clientName}}{{/if}}

المحادثات:
{{{messages}}}

المطلوب:
1. ملخص مختصر (سطر أو سطرين)
2. 3-5 نقاط أساسية من المحادثة
3. مزاج العميل (إيجابي/محايد/سلبي/مستعجل)
4. الإجراء المطلوب القادم من المودريتور

رد بالعربي. ركز على المعلومات المهمة للمودريتور.`,
});

const summarizeFlow = ai.defineFlow(
  { name: 'summarizeConversation', inputSchema: SummarizeInputSchema, outputSchema: SummarizeOutputSchema },
  async (input) => {
    const { output } = await summarizePrompt(input);
    return output!;
  }
);

export async function summarizeConversation(
  messages: string,
  clientName?: string
): Promise<z.infer<typeof SummarizeOutputSchema>> {
  return summarizeFlow({ messages, clientName });
}

// ====== Translate Message ======

const TranslateInputSchema = z.object({
  text: z.string().describe('النص المطلوب ترجمته'),
  targetLanguage: z.string().describe('اللغة المستهدفة: ar أو en أو fr'),
});

const TranslateOutputSchema = z.object({
  translatedText: z.string().describe('النص المترجم'),
  detectedLanguage: z.string().describe('اللغة الأصلية المكتشفة'),
});

export type TranslateOutput = z.infer<typeof TranslateOutputSchema>;

const translatePrompt = ai.definePrompt({
  name: 'translateMessagePrompt',
  input: { schema: TranslateInputSchema },
  output: { schema: TranslateOutputSchema },
  prompt: `ترجم النص التالي إلى {{targetLanguage}}.

النص: {{{text}}}

أرجع:
1. translatedText: النص المترجم
2. detectedLanguage: اسم اللغة الأصلية (بالعربي)

حافظ على نفس النبرة والأسلوب. لو فيه مصطلحات سير ذاتية، استخدم المصطلحات المهنية المعتمدة.`,
});

const translateFlow = ai.defineFlow(
  { name: 'translateMessage', inputSchema: TranslateInputSchema, outputSchema: TranslateOutputSchema },
  async (input) => {
    const { output } = await translatePrompt(input);
    return output!;
  }
);

export async function translateMessage(
  text: string,
  targetLanguage: string = 'ar'
): Promise<z.infer<typeof TranslateOutputSchema>> {
  return translateFlow({ text, targetLanguage });
}
