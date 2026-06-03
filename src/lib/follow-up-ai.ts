/**
 * AI-generated follow-up copy for the smart follow-up engine.
 *
 * Writes a short, free-form Egyptian-Arabic message tailored to the lead's SEGMENT, with the
 * right offer pulled from the official price guide. Returns null on any failure (no key, API
 * error, or a reply that fails the hallucination guard) so the caller falls back to the
 * rule-based template — the follow-up is never dropped and never sends a bad price.
 */
import Anthropic from '@anthropic-ai/sdk';
import { PRICING_BLOCK_COMPACT } from './pricing-config';
import { validateAiReply } from './hallucination-guard';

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
    'هدفك: تطمئن عليه وتعرض ترقية/خدمة إضافية بلطف (LinkedIn 500ج، Portfolio، أو باقة وظيفتك علينا). اقفل بسؤال خفيف.',
};

const SYSTEM_PROMPT = `أنت كاتب رسائل متابعة (follow-up) لشركة CVeeez المصرية لكتابة السير الذاتية.
بتكتب رسالة واتساب واحدة قصيرة جداً (جملة لجملتين، ≤40 كلمة) بالعربي المصري العامي، ودودة وطبيعية، تشجّع العميل يكمل من غير ضغط أو إلحاح.
ابدأ باسم العميل لو متاح. استخدم emoji واحد كحد أقصى. اقفل بسؤال واحد بسيط.
ممنوع تخترع أي سعر — استخدم الأسعار دي فقط كما هي:
${PRICING_BLOCK_COMPACT}
ممنوع أي وعود مضمونة (وظيفة مضمونة / قبول مؤكد). اكتب نص الرسالة فقط، من غير أي مقدمات أو علامات اقتباس أو شرح.`;

const MODEL_NAME = 'claude-haiku-4-5-20251001';

let cachedClient: Anthropic | null = null;
function getClient(): Anthropic | null {
  if (cachedClient) return cachedClient;
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  cachedClient = new Anthropic({ apiKey });
  return cachedClient;
}

export async function generateFollowUpAiMessage(
  segment: FollowUpSegment,
  ctx: FollowUpAiContext,
): Promise<string | null> {
  const client = getClient();
  if (!client) return null;

  try {
    const parts = [SEGMENT_BRIEF[segment]];
    if (ctx.clientName) parts.push(`اسم العميل: ${ctx.clientName.split(' ')[0]}`);
    if (ctx.industry) parts.push(`مجاله: ${ctx.industry}`);
    if (ctx.profile) parts.push(`نوعه: ${ctx.profile}`);
    if (ctx.lastClientMessage) parts.push(`آخر رسالة منه: ${ctx.lastClientMessage.slice(0, 200)}`);
    parts.push('اكتب رسالة المتابعة دلوقتي.');

    const res = await client.messages.create({
      model: MODEL_NAME,
      max_tokens: 220,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: parts.join('\n') }],
    });

    const text = res.content
      .filter((b) => b.type === 'text')
      .map((b) => (b as { text: string }).text)
      .join('\n')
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
