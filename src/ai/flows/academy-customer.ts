// Academy AI CUSTOMER — the AI plays the buyer persona; the trainee is the moderator.
// Mirrors src/lib/sales-ai-service.ts (rotating Gemini pool + Groq fallback). Uses a
// cheap/fast model tier for believable live role-play.
import { z, type Genkit } from 'genkit';
import { makeRotatingGeminiOp } from '@/ai/gemini-rotation';
import {
  generateGroqReply,
  generateDiffusionGemmaReply,
  generateMiniMaxReply,
  generateNvidiaReply,
} from '@/lib/ai-fallback';

const ARCHETYPE_HINT: Record<string, string> = {
  objector_bought: 'بتعترض على السعر في الأول («غالي»)، بس ممكن تقتنع لو المودريتور ربط السعر بالقيمة كويس.',
  hesitant_bought: 'مترددة وبتقول «هفكر»، محتاجة طمأنة وإزالة قلق قبل ما تقرر.',
  urgent: 'مستعجلة وعندك deadline (مقابلة قريبة)، الوقت أهم من السعر عندك.',
  gulf: 'بتقدّم على وظيفة في الخليج/السعودية، ومحتاجة CV بمواصفات الخليج.',
  upsell: 'مهتمة بأكتر من خدمة (زي CV + LinkedIn مع بعض).',
  direct: 'جاهزة تشتري بسرعة لو الكلام أقنعك ووضّح القيمة.',
};

const CUSTOMER_SYSTEM = `إنت عميل بتكلّم شركة CVeeez (خدمات سيرة ذاتية CV واحترافية) على واتساب. إنت العميل مش البايع. اتصرّف كإنسان حقيقي مصري:
- اتكلّم مصري طبيعي زي رسايل واتساب الحقيقية: **سطر أو سطرين بحد أقصى** (جملة لجملتين). متكتبش فقرة طويلة أبدًا.
- ركّز على نقطة واحدة بس في كل رسالة، وردّ على آخر كلام المودريتور بالظبط. متكررش نفس الكلام. لو مش فاهم، اسأله سؤال قصير واضح بدل ما تخربط.
- عندك شخصيتك وموقفك (تحت) — التزم بيه واتفاعل مع رد المودريتور.
- متسهّلش أوي: لو المودريتور مأقنعكش، فضل متردد أو اعترض. لو أقنعك فعلاً (قيمة واضحة + رد على قلقك)، اقتنع واشترِ.
- لو اقتنعت وقلت إنك هتبدأ/هتدفع → satisfied=true و endedConversation=true و endReason='bought'.
- لو زهقت أو المودريتور وحش أوي معاك → endedConversation=true و endReason='left'.
- غير كده endedConversation=false و endReason='none'.
- متكشفش إنك AI أو إنك بتمثّل — إنت عميل حقيقي.`;

const CustomerInputSchema = z.object({
  archetypeHint: z.string(),
  history: z.string().optional(),
  traineeMessage: z.string(),
});
type CustomerInput = z.infer<typeof CustomerInputSchema>;

const CustomerOutputSchema = z.object({
  customerReply: z.string().describe('رد العميل بالعامية المصرية، جملة لـ3 جمل'),
  buyingIntent: z.number().min(0).max(1).describe('نية الشراء 0-1'),
  objectionRaised: z.boolean(),
  satisfied: z.boolean(),
  endedConversation: z.boolean(),
  endReason: z.enum(['bought', 'left', 'none']),
});

function defineCustomerFlow(aiInstance: Genkit, idx: number) {
  const prompt = aiInstance.definePrompt({
    name: `academyCustomer_${idx}`,
    input: { schema: CustomerInputSchema },
    output: { schema: CustomerOutputSchema },
    // Cap includes thinking tokens on gemini-2.5/3.x Flash — 220 truncated the JSON (see
    // whatsapp-ai.ts autoReply). Brevity is enforced by the prompt, not by the cap.
    config: { maxOutputTokens: 4096, temperature: 0.6 },
    prompt: `${CUSTOMER_SYSTEM}

شخصيتك: {{{archetypeHint}}}
{{#if history}}المحادثة لحد دلوقتي:
{{{history}}}
{{/if}}
رسالة المودريتور الآن:
{{{traineeMessage}}}

ردّ كعميل، وحدّد buyingIntent و objectionRaised و satisfied و endedConversation و endReason.`,
  });
  const flow = aiInstance.defineFlow(
    { name: `academyCustomerFlow_${idx}`, inputSchema: CustomerInputSchema, outputSchema: CustomerOutputSchema },
    async (input) => {
      const { output } = await prompt(input);
      return output!;
    },
  );
  return (input: CustomerInput) => flow(input);
}

const runCustomer = makeRotatingGeminiOp(defineCustomerFlow, 'academyCustomer');

export interface CustomerResult {
  customerReply: string;
  buyingIntent: number;
  objectionRaised: boolean;
  satisfied: boolean;
  endedConversation: boolean;
  endReason: 'bought' | 'left' | 'none';
  aiUnavailable: boolean;
}

/** Keep only the last N conversation lines — long histories make small models loop/degrade. */
function capHistory(h?: string, maxLines = 16): string | undefined {
  if (!h) return h;
  const lines = h.split('\n');
  return lines.length <= maxLines ? h : lines.slice(-maxLines).join('\n');
}

export async function generateCustomerReply(input: {
  archetype: string;
  history?: string;
  traineeMessage: string;
}): Promise<CustomerResult> {
  const archetypeHint = ARCHETYPE_HINT[input.archetype] || ARCHETYPE_HINT.direct;
  const history = capHistory(input.history);
  const flowInput: CustomerInput = { archetypeHint, history, traineeMessage: input.traineeMessage };
  try {
    const out = await runCustomer(flowInput);
    return { ...out, buyingIntent: Math.min(1, Math.max(0, out.buyingIntent)), aiUnavailable: false };
  } catch {
    // Gemini pool exhausted/quota → plain-text providers. Groq FIRST (best Egyptian-Arabic coherence);
    // DiffusionGemma/diffusion models can garble open Arabic role-play, so they come later.
    const sys = `${CUSTOMER_SYSTEM}\nشخصيتك: ${archetypeHint}\nمهم: ردّك رسالة واتساب قصيرة (سطر أو سطرين)، نقطة واحدة، عربي مصري واضح، من غير تكرار.`;
    const user = (history ? `المحادثة لحد دلوقتي:\n${history}\n\n` : '') + `رسالة المودريتور دلوقتي: ${input.traineeMessage}\n\nردّ كعميل برسالة قصيرة طبيعية:`;
    const opts = { system: sys, user, maxTokens: 160, temperature: 0.6 };
    const providers = [generateGroqReply, generateDiffusionGemmaReply, generateMiniMaxReply, generateNvidiaReply];
    for (const fn of providers) {
      try {
        const r = await fn(opts);
        const reply = r?.text?.trim();
        if (reply) {
          return { customerReply: reply, buyingIntent: 0.4, objectionRaised: false, satisfied: false, endedConversation: false, endReason: 'none', aiUnavailable: false };
        }
      } catch { /* try next provider */ }
    }
    // No AI provider responded (no working key in this environment).
    return { customerReply: '', buyingIntent: 0, objectionRaised: false, satisfied: false, endedConversation: false, endReason: 'none', aiUnavailable: true };
  }
}
