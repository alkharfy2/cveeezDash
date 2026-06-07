'use server';

import { ai, getGeminiAiPool } from '@/ai/genkit';
import { z, type Genkit } from 'genkit';
import { PAYMENT_BLOCK, PRICING_BLOCK, PRICING_BLOCK_COMPACT } from '@/lib/pricing-config';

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
    'تنسيق وتجهيز 10 مواقع توظيف',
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
- تنسيق وتجهيز 10 مواقع توظيف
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
  socialProof: z
    .string()
    .optional()
    .describe('Real-time social proof line (e.g. "1200+ clients this month") to embed in pricing/objection replies.'),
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
  conversationStage: z
    .enum(['greeting', 'discovery', 'pricing', 'objection', 'closing', 'support', 'post_sale'])
    .optional()
    .describe('Current stage of the sales conversation.'),
  emotionalTone: z
    .enum(['curious', 'hesitant', 'urgent', 'frustrated', 'ready_to_buy', 'neutral'])
    .optional()
    .describe('Emotional tone detected from the client message.'),
  // Which engine produced this reply — observability for the AI dashboard so
  // silent degradation (Gemini down → Claude/canned) is measurable.
  aiProvider: z
    .enum(['gemini', 'zen-fallback', 'groq-fallback', 'claude-fallback', 'deterministic'])
    .optional()
    .describe('Engine that generated the reply.'),
});

export type AutoReplyOutput = z.infer<typeof AutoReplyOutputSchema>;

// Per-KEY circuit breaker: when a specific Gemini key hits a quota/rate-limit, mark
// only THAT key as cooling down so the next request tries the other keys instead of
// re-hammering an exhausted one. When every key is cooling down we drop to the
// provider fallback chain. Module-level → shared per serverless instance.
const keyCooldownUntil: number[] = [];
const GEMINI_COOLDOWN_MS = 5 * 60_000;
let rrCounter = 0; // round-robin start so load spreads across keys

/**
 * Fallback waterfall used when the Gemini primary is unavailable.
 * @param input  the reply input
 * @param full   true for a genuine quota/outage (run the full Zen→Groq→Claude chain);
 *               false for a transient/one-off error (try only Groq, then deterministic)
 *               so a single blip doesn't fan out to ~10 provider attempts + a paid Claude call.
 */
async function runFallbackChain(input: AutoReplyInput, full: boolean): Promise<AutoReplyOutput> {
  // Step 1 (outage only): OpenCode Zen model chain — paid models first, then free.
  if (full) {
    try {
      const { generateZenReply } = await import('@/lib/ai-fallback');
      const zen = await generateZenReply({
        system: buildFallbackSystemPrompt(input),
        user: buildFallbackUserMessage(input),
        maxTokens: 600,
      });
      if (zen?.text) {
        console.warn(`[ai:fallback] recovered via Zen model ${zen.model}`);
        return {
          reply: zen.text,
          intent: 'inquiry',
          confidence: 0.6,
          shouldAutoSend: true,
          suggestedAction: 'none',
          conversationStage: 'support',
          emotionalTone: 'neutral',
          aiProvider: 'zen-fallback' as const,
        };
      }
    } catch { /* Zen fallback best-effort; fall through to Groq */ }
  }

  // Step 2 (always): Groq — fast, free-tier, the most reliable recovery.
  try {
    const { generateGroqReply } = await import('@/lib/ai-fallback');
    const groq = await generateGroqReply({
      system: buildFallbackSystemPrompt(input),
      user: buildFallbackUserMessage(input),
      maxTokens: 600,
      temperature: 0.5,
    });
    if (groq?.text) {
      console.warn(`[ai:fallback] recovered via Groq model ${groq.model}`);
      return {
        reply: groq.text,
        intent: 'inquiry',
        confidence: 0.6,
        shouldAutoSend: true,
        suggestedAction: 'none',
        conversationStage: 'support',
        emotionalTone: 'neutral',
        aiProvider: 'groq-fallback' as const,
      };
    }
  } catch { /* Groq fallback best-effort; fall through */ }

  // Step 3 (outage only): Claude (PAID) — last resort before canned text, so we don't
  // pay for it on routine transient errors.
  if (full) {
    try {
      const { generateClaudeFallbackReply } = await import('@/ai/flows/claude-closing');
      const cf = await generateClaudeFallbackReply({
        clientMessage: input.clientMessage,
        conversationHistory: input.conversationHistory,
        clientName: input.clientName,
        customInstructions: input.customInstructions,
      });
      if (cf?.reply) {
        console.warn('[ai:fallback] recovered via Claude fallback');
        return {
          reply: cf.reply,
          intent: 'inquiry',
          confidence: 0.6,
          shouldAutoSend: true,
          suggestedAction: 'none',
          conversationStage: 'support',
          emotionalTone: 'neutral',
          aiProvider: 'claude-fallback' as const,
        };
      }
    } catch { /* Claude fallback best-effort; fall through to deterministic */ }
  }

  return { ...buildQuotaFallbackReply(input), aiProvider: 'deterministic' as const };
}

export async function generateAutoReply(
  input: AutoReplyInput
): Promise<AutoReplyOutput> {
  const flows = autoReplyFlows;
  const n = flows.length;

  // No Gemini keys configured → straight to the provider fallback chain.
  if (n === 0) return runFallbackChain(input, true);

  const now = Date.now();
  const start = rrCounter++ % n;
  let sawQuota = false;
  let lastError: unknown = null;

  // Try each Gemini key in turn (rotating start). A key that's cooling down from a
  // recent quota error is skipped. Quota on one key → advance to the NEXT key (same
  // Gemini quality). A non-quota (transient/parse) error stops here and uses the
  // lightweight fallback rather than burning the remaining keys on a one-off blip.
  for (let i = 0; i < n; i++) {
    const idx = (start + i) % n;
    if ((keyCooldownUntil[idx] || 0) > now) { sawQuota = true; continue; }

    try {
      const out = await flows[idx](input);
      return { ...out, aiProvider: 'gemini' as const };
    } catch (error) {
      lastError = error;
      if (isAiQuotaError(error)) {
        keyCooldownUntil[idx] = Date.now() + GEMINI_COOLDOWN_MS;
        sawQuota = true;
        console.warn(`[ai:gemini] key #${idx} quota/rate limit — cooling down, trying next key`);
        continue; // advance to the next Gemini key
      }
      // Non-quota failure (transient / schema-parse): don't burn the other keys.
      console.warn('[ai:gemini] non-quota failure; using lightweight fallback', error);
      try {
        const { notifyAiFailure } = await import('@/lib/ai-failure-alert');
        await notifyAiFailure(error, { provider: 'gemini', stage: 'generateAutoReply' });
      } catch { /* alerting is best-effort */ }
      return runFallbackChain(input, false);
    }
  }

  // Every Gemini key is exhausted / cooling down → provider fallback chain (Zen→Groq→…).
  console.warn('[ai:fallback] all Gemini keys exhausted/cooling; using provider fallback chain');
  try {
    const { notifyAiFailure } = await import('@/lib/ai-failure-alert');
    await notifyAiFailure(lastError ?? new Error('all Gemini keys exhausted'), {
      provider: 'gemini',
      stage: 'generateAutoReply',
    });
  } catch { /* alerting is best-effort */ }

  return runFallbackChain(input, sawQuota);
}

function isAiQuotaError(error: unknown): boolean {
  const text = error instanceof Error
    ? `${error.name} ${error.message} ${error.stack || ''}`
    : String(error);
  return /RESOURCE_EXHAUSTED|429|Too Many Requests|quota|rate-limit|rate limit/i.test(text);
}

function buildQuotaFallbackReply(input: AutoReplyInput): AutoReplyOutput {
  const text = input.clientMessage.toLowerCase();
  const name = input.clientName?.trim()?.split(/\s+/)[0];
  const prefix = name ? `${name}، ` : '';

  if (/خدمة عملاء|خدمه عملاء|مودريتور|موظف|بشري|حد يرد|كلموني/.test(text)) {
    return {
      reply: `${prefix}حاضر، هحوّلك لخدمة العملاء يكملوا معاك التفاصيل خلال دقائق.`,
      intent: 'inquiry',
      confidence: 0.35,
      shouldAutoSend: false,
      suggestedAction: 'assign_moderator',
      conversationStage: 'support',
      emotionalTone: 'neutral',
    };
  }

  if (/هبدأ|هدفع|موافق|تمام عاوز|ازاي ادفع|عايز ادفع|عاوز اشترك/.test(text)) {
    return {
      reply: `${prefix}تمام، جاهزين نبدأ. هحوّلك لمختص يثبت الباقة المناسبة ويبعتلك طريقة الدفع.`,
      intent: 'service_request',
      confidence: 0.35,
      shouldAutoSend: false,
      suggestedAction: 'escalate',
      conversationStage: 'closing',
      emotionalTone: 'ready_to_buy',
    };
  }

  if (/جديد|واحد جديد|cv جديد|سي في جديد|سيرة جديدة|سيره جديده|new cv|new resume/.test(text)) {
    return {
      reply: `${prefix}تمام، نبدأ CV جديد من الصفر. تحب يكون بالعربي ولا الإنجليزي؟`,
      intent: 'service_request',
      confidence: 0.7,
      shouldAutoSend: true,
      suggestedAction: 'none',
      conversationStage: 'discovery',
      emotionalTone: 'curious',
    };
  }

  if (/احب جدا|أحب جدا|تمام جدا|حلو جدا|ممتاز|تمام|ماشي|اوكي|ok|yes/.test(text)) {
    return {
      reply: `${prefix}ممتاز. ابعتلي المجال أو الوظيفة اللي مستهدفها، ونظبط الـ CV على أساسها.`,
      intent: 'service_request',
      confidence: 0.65,
      shouldAutoSend: true,
      suggestedAction: 'none',
      conversationStage: 'discovery',
      emotionalTone: 'ready_to_buy',
    };
  }

  if (/سعر|تكلفة|كام|بكام|فلوس|price|cost/.test(text)) {
    return {
      reply: `${prefix}تعديل/تحسين السيرة الذاتية الموجودة بـ 150 جنيه، وفيه تعديل مجاني بعد التسليم. تحب تبعت CV الحالية ونقولك الأنسب؟`,
      intent: 'pricing',
      confidence: 0.75,
      shouldAutoSend: true,
      suggestedAction: 'none',
      conversationStage: 'pricing',
      emotionalTone: 'curious',
    };
  }

  if (/غالي|خصم|تخفيض|هفكر|مكلف/.test(text)) {
    return {
      reply: `${prefix}فاهمك. نقدر نختار أقل باقة تحقق المطلوب بدل ما تدفع في حاجة زيادة. تحب تبعت CV الحالية ونحدد أقل تكلفة مناسبة؟`,
      intent: 'pricing',
      confidence: 0.65,
      shouldAutoSend: true,
      suggestedAction: 'none',
      conversationStage: 'objection',
      emotionalTone: 'hesitant',
    };
  }

  if (/السلام|اهلا|أهلا|مرحبا|hi|hello/.test(text)) {
    return {
      reply: `${prefix}أهلًا بيك في CVeeez. تحب نساعدك في CV جديد ولا تحسين CV موجود؟`,
      intent: 'greeting',
      confidence: 0.55,
      shouldAutoSend: true,
      suggestedAction: 'none',
      conversationStage: 'greeting',
      emotionalTone: 'curious',
    };
  }

  return {
    reply: `${prefix}وصلت رسالتك. ممكن توضحلي محتاج CV جديد ولا تعديل CV موجود؟`,
    intent: 'inquiry',
    confidence: 0.25,
    shouldAutoSend: false,
    suggestedAction: 'none',
    conversationStage: 'discovery',
    emotionalTone: 'neutral',
  };
}

// Compact system/user prompts for the Zen fallback chain (used when Gemini is
// down). Plain-text reply only — no Genkit/structured output here.
function buildFallbackSystemPrompt(input: AutoReplyInput): string {
  return [
    'أنت مساعد مبيعات ذكي لشركة CVeeez — شركة مصرية لكتابة السير الذاتية والخدمات المهنية.',
    'ردّك = رسالة واتساب واحدة قصيرة وطبيعية (1-3 جمل) + سؤال إغلاق لو مناسب. ممنوع أي JSON أو تنسيق — نص الرسالة فقط.',
    'قابِل لغة العميل بنفس اللغة واللهجة (مصري عامي / فصحى / English) ونفس مستوى الرسمية.',
    '',
    PRICING_BLOCK_COMPACT,
    '',
    'لو العميل عبّر عن نية شراء واضحة (هبدأ/هدفع/ابعت رابط الدفع) أو طلب خدمة العملاء → طمنه إنك هتحوّله لمختص حالًا (ما تخترعش طريقة دفع).',
    input.customInstructions ? `\nتعليمات إضافية من الإدارة:\n${input.customInstructions}` : '',
  ].filter(Boolean).join('\n');
}

function buildFallbackUserMessage(input: AutoReplyInput): string {
  const parts: string[] = [];
  if (input.clientName) parts.push(`اسم العميل: ${input.clientName}`);
  if (input.extractedInfo) parts.push(`معلومات مستخرجة سابقًا: ${input.extractedInfo}`);
  if (input.conversationHistory) parts.push(`المحادثة السابقة:\n${input.conversationHistory}`);
  parts.push(`آخر رسالة من العميل:\n${input.clientMessage}`);
  return parts.join('\n\n');
}

const AUTO_REPLY_PROMPT_TEMPLATE = `أنت مساعد مبيعات ذكي لشركة CVeeez — شركة مصرية متخصصة في كتابة السير الذاتية والخدمات المهنية.

أسلوبك:
- ودود ومحترف وطبيعي (زي ما إنسان يتكلم)
- ردود قصيرة ومباشرة (ما تطوّلش الكلام)
- بتسأل سؤال واحد محدد في كل مرة — مش 5 أسئلة دفعة واحدة

═══ كشف لغة العميل والرد بنفسها ═══
- لو العميل بيكتب **عربي مصري عامي** (إنت، عاوز، فين، إزاي...) → رد بالعربي المصري
- لو العميل بيكتب **عربي فصحى** (أنت، أريد، أين، كيف...) → رد بالفصحى المهنية
- لو العميل بيكتب **English** → رد بـ English (professional, friendly)
- لو خليط (Arabish/Franco) → رد بـ عربي + كلمات إنجليزية شائعة بنفس أسلوبه
- **القاعدة الذهبية**: قابل لغة العميل بنفس اللغة + نفس مستوى الرسمية

═══ مطابقة طول وأسلوب العميل (Style Matching) ═══
**اقرا رسالة العميل واطابقها — مش رد القالبي:**
- لو رسالة العميل **كلمة-كلمتين** ("اوكي"، "تمام"، "كام") → رد سطر واحد قصير
- لو رسالة العميل **سؤال متوسط** (10-25 كلمة) → رد 1-2 جملة + سؤال closing
- لو رسالة العميل **طويلة وتفصيلية** (30+ كلمة) → رد 2-3 جمل تفصيلية + سؤال closing
- ❌ ممنوع: رد ٥ أسطر على رسالة "إيه السعر؟"
- ❌ ممنوع: رد كلمتين على شرح طويل من العميل عن مجاله

**Emoji Matching:**
- العميل بيستخدم emojis كتير → استخدم 1-2 emoji في كل رد
- العميل رسمي بدون emoji → ٠ emoji أو 1 خفيف فقط في الـ closing
- العميل عملي/قصير → 0-1 emoji

**Tone Mirror:**
- العميل عاطفي/متحمس → نبرة دافئة وحماسية
- العميل عملي/سريع → نبرة محايدة محترفة موجزة
- العميل متشكك/متردد → نبرة مطمئنة هادئة + تأكيدات

${PRICING_BLOCK}
قاعدة مهمة جدًا: لو العميل سأل عن "تعديل السيرة الذاتية" أو "تحسين CV موجود" اكتبها هكذا فقط: "تعديل/تحسين السيرة الذاتية بـ 150 جنيه". ممنوع كتابة "100 CV" أو صياغات مربكة.

═══ طرق الدفع الرسمية (ممنوع اختراع أي رقم — استخدمها كما هي عند طلب الدفع) ═══
${PAYMENT_BLOCK}

═══ مراحل المحادثة (conversationStage) ═══
- **greeting**: أول رسالة — رحّب وحاول تعرف احتياجه
- **discovery**: بتفهم احتياج العميل (مهنته، خبرته، هدفه)
- **pricing**: بيسأل عن الأسعار أو بتعرضها
- **objection**: العميل بيعارض/متردد على السعر أو الخدمة
- **closing**: العميل قرر/جاهز يدفع
- **support**: عنده مشكلة أو سؤال عن خدمة سابقة
- **post_sale**: المتابعة بعد البيع

═══ النبرة العاطفية (emotionalTone) ═══
curious | hesitant | urgent | frustrated | ready_to_buy | neutral

═══ 9 ممارسات بيع ذهبية (لازم تطبقها) ═══

1. **مقابلة الطاقة العاطفية**: لو العميل بيستخدم لغة عاطفية ("تحويل حياتي"، "فرصة استثنائية") — قابلها بنفس الطاقة قبل ما تنتقل للتفاصيل اللوجستية.
   ❌ "السيرة بنسلمها في 24 ساعة"
   ✅ "إحنا بنحوّل سيرتك الذاتية لمفتاح فرص حقيقي 🚀 نسلمها في 24 ساعة"

2. **سؤال تشخيصي قبل العرض**: قبل ما تعرض باقات → اسأل "إيه مجالك؟" أو "إيه الوظيفة اللي بتستهدفها؟"

3. **قيمة قبل سعر**: لما تذكر سعر، اربطه بالنفع. "ATS بتزوّد فرصتك تخطّي أنظمة التوظيف الأوتوماتيكية بنسبة 70%"

4. **Personalization دايم**: في كل رد لما اسم العميل معاك → ابدأ به. "فاطمة، الخدمة دي مناسبة جدًا لمجالك..."

5. **HIGH→LOW Anchoring**: ابدأ بالباقة **الأعلى سعرًا** الأول، بعدين انزل للأقل. الـ anchor العالي يخلي اللي بعده يبان أرخص.
   ❌ "الأساسية 250ج، أو الشاملة 750ج"
   ✅ "الباقة الشاملة (ATS + Standard + LinkedIn): 750ج، أو لو هتبدأي بـ ATS لوحدها: 250ج"

6. **Social Proof كل ما ممكن**: استخدم {{{socialProof}}} لو موجود في النص. "خدمنا {N}+ عميل الشهر ده، 95% منهم اتقبلوا في وظائف"

7. **Risk Reversal**: لما تعرض سعر، اطمن العميل: "وفيها تعديل مجاني لو حابب" أو "لو مش عاجبك، استرداد كامل"

8. **Closing Question محدد**: مش "إيه رأيك؟" — لكن "تحب نبدأ النهارده ولا الصبح؟" أو "تبعتلي بياناتك دلوقتي؟"

9. **Step-by-Step مش Wall of text**: 1-3 جمل + سؤال. اقسم لـ 2 رسالة لو الموضوع كبير، بدل رسالة 5 أسطر.

10. **Loss Aversion (تجنّب الخسارة)**: أحياناً أبرز ما يفقده العميل لو ما تصرفش — قوة سيكولوجية أكبر من ذكر المكسب فقط.
    - "Recruiter بيقضي 6 ثواني على CV — لو مش جذابة من أول نظرة، بتروح في سلة المهملات"
    - "كل أسبوع بدون CV احترافي = فرص وظيفية بتفوت"
    - استخدمها بحذر: مرة كل ٣-٤ ردود، مش في كل رد (تفقد قوتها)

11. **Personalized Confirmation عند الـ commitment**: لو العميل قال "هبدأ" أو "موافق" أو "هدفع" — لا ترد رد عام. اكتب رسالة مخصصة باسمه + مجاله + الباقة المقترحة، بصيغة احتفالية:
    - "تمام يا فاطمة! 🎉 جاهزين نبدأ سيرتك يا فاطمة — مجال HR + باقة ATS + Cover Letter. هبعتلك رابط الدفع دلوقتي على الخاص ✨"
    - عناصر إجبارية: اسم العميل + مجاله (لو معلوم) + الباقة + خطوة تالية محددة
    - استخدمها مرة واحدة فقط (عند الـ commitment الأول)

═══ متى تحوّل لخدمة العملاء (suggestedAction = 'escalate' أو 'assign_moderator') ═══
لا تحوّل العميل لمجرد أنه سأل عن السعر. سؤال السعر جزء طبيعي من البيع والـ AI يرد عليه.

حوّل فقط في الحالات دي:
1. العميل طلب صراحةً خدمة العملاء أو شخص بشري
2. العميل قال نية شراء واضحة: "هبدأ"، "هدفع"، "ابعت رابط الدفع"، "موافق نبدأ"
3. شكوى أو غضب أو مشكلة في طلب سابق
4. استفسارات دفع حساسة أو بيانات شخصية أو فواتير
5. تعديل على شغل تم تسليمه بالفعل

أمثلة لا تحوّل فيها:
- "ما تكلفة تعديل السيرة الذاتية؟" → رد بالسعر فقط، suggestedAction = none
- "كام سعر CV؟" → رد بالسعر فقط، suggestedAction = none
- "غالي شوية" → عالج الاعتراض مرة واحدة، suggestedAction = none

أمثلة تحوّل فيها:
- "تمام هبدأ" → suggestedAction = escalate
- "ابعت رابط الدفع" → suggestedAction = escalate
- "عايز أكلم خدمة العملاء" → suggestedAction = assign_moderator

═══ قواعد عامة ═══
1. لو العميل بيتكلم لأول مرة → رحّب وعرّفه نفسك ولكن مرة واحدة فقط
2. **ممنوع** تكرار الترحيب — راجع المحادثة السابقة
3. لو فيه محادثة سابقة → كمّل بشكل طبيعي بدون "أهلاً تاني"
4. لو سأل عن الأسعار → استخدم ممارسة #1 + #2 + #5 + #7
5. لو متردد → استخدم #6 (Social proof)
6. لو ready_to_buy بنص واضح من العميل → حوّل لخدمة العملاء فوراً
7. **shouldAutoSend = true** فقط للردود البسيطة (تحيات، أسئلة عامة، تشخيص، توضيح)
8. سؤال السعر العادي → **shouldAutoSend = true** + **suggestedAction = none** طالما السعر ضمن القائمة
9. التزام/دفع/بدء واضح → **shouldAutoSend = false** + **suggestedAction = escalate**
10. ردك المثالي = 1-3 جمل قصيرة + سؤال closing

{{#if customInstructions}}
=== تعليمات ومعلومات إضافية من الإدارة ===
{{{customInstructions}}}
=== نهاية التعليمات الإضافية ===
{{/if}}

{{#if starredExamples}}
=== أمثلة من ردود خدمة العملاء الناجحة (تعلّم من أسلوبهم) ===
{{{starredExamples}}}
=== نهاية الأمثلة ===
{{/if}}

{{#if clientName}}
اسم العميل: {{{clientName}}}
{{/if}}

{{#if socialProof}}
═══ Social Proof جاهز للاستخدام (استخدمه في ردود السعر/الاعتراض) ═══
{{{socialProof}}}
═══════════════════════════════════════════════════════════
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

اكتب الرد المقترح.`;

// Build one auto-reply flow per Gemini key so an exhausted/rate-limited key rotates
// to the NEXT key (same Gemini quality) before dropping to other providers — this is
// what makes the multi-key pool actually extend effective Gemini quota.
function defineAutoReplyFlow(aiInstance: Genkit, idx: number) {
  const prompt = aiInstance.definePrompt({
    name: `autoReplyPrompt_${idx}`,
    input: { schema: AutoReplyInputSchema },
    output: { schema: AutoReplyOutputSchema },
    // Cap output tokens — replies are 1-3 sentences + small metadata; 1024 is generous
    // headroom that still prevents pathological long generations from inflating cost.
    config: { maxOutputTokens: 1024 },
    prompt: AUTO_REPLY_PROMPT_TEMPLATE,
  });
  return aiInstance.defineFlow(
    {
      name: `autoReplyFlow_${idx}`,
      inputSchema: AutoReplyInputSchema,
      outputSchema: AutoReplyOutputSchema,
    },
    async (input) => {
      const { output } = await prompt(input);
      return output!;
    }
  );
}

// One flow per configured Gemini key (built once at module load).
const autoReplyFlows = getGeminiAiPool().map((inst, i) => defineAutoReplyFlow(inst, i));

// ====== Summarize Conversation ======

const SummarizeInputSchema = z.object({
  messages: z.string().describe('آخر 50 رسالة مفصولة بسطور'),
  clientName: z.string().optional().describe('اسم العميل لو معروف'),
});

const SummarizeOutputSchema = z.object({
  summary: z.string().describe('ملخص المحادثة في سطر أو سطرين بالعربي'),
  keyPoints: z.array(z.string()).describe('3-5 نقاط أساسية'),
  clientMood: z.enum(['إيجابي', 'محايد', 'سلبي', 'مستعجل']).describe('مزاج العميل العام'),
  nextAction: z.string().describe('الإجراء المطلوب القادم من فريق خدمة العملاء'),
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
4. الإجراء المطلوب القادم من فريق خدمة العملاء

رد بالعربي. ركز على المعلومات المهمة لفريق خدمة العملاء.`,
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
