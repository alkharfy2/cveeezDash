/**
 * AI-generated follow-up copy for the smart follow-up engine.
 *
 * Writes a short, free-form Egyptian-Arabic message tailored to the lead's SEGMENT, with the
 * right offer pulled from the official price guide. Returns null on any failure (no key, API
 * error, or a reply that fails the hallucination guard) so the caller falls back to the
 * rule-based template — the follow-up is never dropped and never sends a bad price.
 *
 * Engine: Gemini (the provider the account actually has quota for), with full multi-key
 * rotation via makeRotatingGeminiOp — the SAME path as the main WhatsApp auto-reply. (The old
 * implementation used Claude Haiku only, which silently failed on the $0 Anthropic balance and
 * fell back to the rule-based template on EVERY message.)
 */
import { z, type Genkit } from 'genkit';
import { makeRotatingGeminiOp } from '@/ai/gemini-rotation';
import { PRICING_BLOCK_COMPACT } from './pricing-config';
import { validateAiReply } from './hallucination-guard';
import { firstNameForGreeting } from './smart-follow-up-engine';

export type FollowUpSegment = 'cold_silent' | 'details_no_buy' | 'price_ghost' | 'post_sale';

export interface FollowUpAiContext {
  clientName?: string;
  industry?: string;
  profile?: string;
  stage?: string;
  lastClientMessage?: string;
}

/** Per-segment brief: the situation + the goal + the right offer to steer the AI. */
const SEGMENT_BRIEF: Record<FollowUpSegment, string> = {
  cold_silent:
    'الموقف: العميل بعت رسالة أو اتنين وسكت بعد ما رددنا (لسه ما اتكلمناش عن سعر). ' +
    'هدفك: ترجّع الحوار بلطف من غير أي ضغط. رحّب باسمه، اعرض قيمة بسيطة (تبعتله نموذج CV من مجاله، أو اسأله سؤال تشخيصي عن مجاله/هدفه)، ' +
    'وممكن تذكر إن أبسط بداية ATS + Cover Letter بـ250ج. اقفل بسؤال خفيف.',
  details_no_buy:
    'الموقف: العميل أخد التفاصيل/السعر وقال تمام بس ما اشتراش. ' +
    'هدفك: تشيل التردد بخطوة عملية واحدة. اعرض عليه إنك تفحصله سيرته الحالية مجاناً، أو تساعده يبعت بياناته خطوة بخطوة، أو تبدأوا دلوقتي. ' +
    'اقفل بسؤال محدد (تبعتلي سيرتك أفحصهالك؟ / أساعدك ترسل بياناتك؟).',
  price_ghost:
    'الموقف: العميل سأل عن السعر وغاب من غير ما يكمّل. ' +
    'هدفك: قيمة قبل سعر، وبعدين اعرض عرض 20% معتمد مناسب من القائمة (زي Career Starter بـ600ج بدل 750، أو الباقة الشاملة 750ج). ' +
    'اقفل بسؤال إغلاق.',
  post_sale:
    'الموقف: العميل اشترى واستلم خدمته. ' +
    'هدفك: تطمئن عليه وتعرض ترقية/خدمة إضافية بلطف (LinkedIn 500ج، Portfolio، أو باقة من باقات التوظيف). اقفل بسؤال خفيف.',
};

const FollowUpInputSchema = z.object({
  brief: z.string().describe('الموقف والهدف والعرض المناسب للشريحة'),
  clientName: z.string().optional().describe('الاسم الأول للعميل لو متاح'),
  industry: z.string().optional().describe('مجال العميل لو معروف'),
  profile: z.string().optional().describe('نوع العميل (طالب/خريج/خبرة...)'),
  lastClientMessage: z.string().optional().describe('آخر رسالة من العميل لو متاحة'),
});
type FollowUpInput = z.infer<typeof FollowUpInputSchema>;

const FollowUpOutputSchema = z.object({
  message: z.string().describe('نص رسالة المتابعة فقط — بدون أي مقدمات أو علامات اقتباس'),
});

function defineFollowUpFlow(aiInstance: Genkit, idx: number) {
  const prompt = aiInstance.definePrompt({
    name: `followUpMessage_${idx}`,
    input: { schema: FollowUpInputSchema },
    output: { schema: FollowUpOutputSchema },
    // Cap includes thinking tokens on gemini-2.5/3.x Flash — 300 truncated the JSON (see
    // whatsapp-ai.ts autoReply). A short message still costs the same under a higher cap.
    config: { maxOutputTokens: 4096 },
    prompt: `أنت كاتب رسائل متابعة (follow-up) لشركة CVeeez المصرية لكتابة السير الذاتية.
بتكتب رسالة واتساب واحدة قصيرة جداً (جملة لجملتين، ≤40 كلمة) بالعربي المصري العامي الصحيح، ودودة وطبيعية، تشجّع العميل يكمل من غير ضغط أو إلحاح.

قواعد إلزامية:
- ابدأ باسم العميل لو متاح.
- لازم تكون الرسالة فيها عرض أو قيمة واضحة (سعر/خصم/نموذج/فحص مجاني) — مش مجرد "لو محتاج حاجة احنا موجودين".
- استخدم emoji واحد كحد أقصى، واقفل بسؤال واحد بسيط.
- عربي سليم بدون أي أخطاء إملائية. اكتب "السيرة الذاتية" أو "الـ CV" — وممنوع نهائياً تكتب كلمة "السيديهه".
- ممنوع تخترع أي سعر — استخدم الأسعار دي فقط كما هي:
${PRICING_BLOCK_COMPACT}
- ممنوع أي وعود مضمونة (وظيفة مضمونة / قبول مؤكد).

الموقف والهدف لهذه الرسالة:
{{{brief}}}

{{#if clientName}}اسم العميل: {{clientName}}{{/if}}
{{#if industry}}مجاله: {{industry}}{{/if}}
{{#if profile}}نوعه: {{profile}}{{/if}}
{{#if lastClientMessage}}آخر رسالة منه: {{{lastClientMessage}}}{{/if}}

اكتب نص الرسالة فقط في الحقل message.`,
  });

  const flow = aiInstance.defineFlow(
    { name: `followUpMessageFlow_${idx}`, inputSchema: FollowUpInputSchema, outputSchema: FollowUpOutputSchema },
    async (input: FollowUpInput) => {
      const { output } = await prompt(input);
      return output!;
    },
  );
  return (input: FollowUpInput) => flow(input);
}

// Per-key rotating runner — tries every Gemini key/model with failover (same as auto-reply).
const runFollowUp = makeRotatingGeminiOp(defineFollowUpFlow, 'followUpMessage');

export async function generateFollowUpAiMessage(
  segment: FollowUpSegment,
  ctx: FollowUpAiContext,
): Promise<string | null> {
  try {
    const res = await runFollowUp({
      brief: SEGMENT_BRIEF[segment],
      clientName: firstNameForGreeting(ctx.clientName) || undefined,
      industry: ctx.industry || undefined,
      profile: ctx.profile || undefined,
      lastClientMessage: ctx.lastClientMessage ? ctx.lastClientMessage.slice(0, 200) : undefined,
    });

    const text = (res?.message || '')
      .trim()
      .replace(/^["'«»]+|["'«»]+$/g, '')
      .trim();

    if (!text) return null;

    // Safety net: never send AI copy that fails the price/claims guard.
    const guard = validateAiReply(text);
    if (!guard.ok) {
      console.warn(`[follow-up-ai] guard blocked (${guard.reason}) — falling back to template`);
      return null;
    }
    return text;
  } catch (err) {
    console.warn('[follow-up-ai] generation failed, falling back to template:', err);
    return null;
  }
}
