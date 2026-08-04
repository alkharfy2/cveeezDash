'use server';
/**
 * @fileOverview Tell an ANSWER apart from a QUESTION, and answer the question.
 *
 * ─── WHY THIS EXISTS ────────────────────────────────────────────────────────
 *
 * The funnel is a deterministic state machine, and that is the right shape for
 * it: the price is always the price, generation is always gated on real data,
 * nothing is ever invented. But it had one blind spot — it took whatever text
 * arrived and stored it as the answer to whatever it had just asked.
 *
 * From a real test run (conversation 201061891345, 3 Aug 2026):
 *
 *   22:35:30  us      اسم حضرتك الكامل زي ما تحب يظهر في السيرة؟
 *   22:35:52  client  ممكن اشوف اشكال ليها
 *   22:36:01  us      الوظيفة اللي بتقدّم عليها إيه؟
 *
 * She asked to see samples. It was stored as her NAME and the flow moved on.
 * Three minutes later, looking at her preview, she wrote "دة مش اسمى". Had she
 * paid the 150 EGP first, she would have received a CV with "ممكن اشوف اشكال
 * ليها" printed where her name goes. The same run stored "ممكن تعملى واحد" and
 * "ممكن انت تعرض عليا انجازات" as answers too.
 *
 * No regex fixes this. "ممكن اشوف اشكال ليها" and "هدير عبدالرحمن مصطفى" are
 * both just Arabic text; only meaning separates them. So one cheap call, at the
 * one place the state machine cannot see.
 *
 * ─── WHAT IT IS NOT ALLOWED TO DO ───────────────────────────────────────────
 *
 * It classifies and it explains. It does NOT decide the price, whether the data
 * is complete, or what goes on the CV — those stay in code, because that is
 * where a hallucination costs money. Every number it may say is passed IN.
 */

import { z } from 'genkit';
import { ai, GEMINI_MODELS, getGeminiAiPool } from '@/ai/genkit';

const FunnelAssistOutputSchema = z.object({
  kind: z
    .enum(['answer', 'question', 'needs_human'])
    .describe(
      'answer = the client is answering the question we asked. '
      + 'question = they are asking something, objecting, or asking for help instead. '
      + 'needs_human = they are angry, want a person, or want something this flow cannot do.',
    ),
  reply: z
    .string()
    .describe(
      'What to say back when kind is question or needs_human. Egyptian Arabic, two short lines '
      + 'at most. Empty string when kind is answer.',
    ),
});
export type FunnelAssistOutput = z.infer<typeof FunnelAssistOutputSchema>;

export interface FunnelAssistInput {
  /** The question the funnel just asked, verbatim. */
  question: string;
  /** What the client sent back. */
  clientMessage: string;
  /** Menu titles, when the current step is a menu — so the AI can explain them. */
  options?: string[];
  /** Facts the AI is allowed to state. Nothing outside this may be asserted. */
  facts: string;
}

const SYSTEM = `انت مساعد في شركة CVeeez المصرية بتعمل سير ذاتية. العميل بيتكلم معانا على واتساب وإحنا بنسأله أسئلة عشان نجهّز سيرته.

مهمتك: تحدد الرسالة اللي جاية دي **إجابة على سؤالنا** ولا **حاجة تانية** — وتردّ لو كانت حاجة تانية.

═══ إزاي تحدد ═══

**answer** — العميل بيجاوب على السؤال. حتى لو الإجابة ناقصة أو مكتوبة بشكل غريب أو فيها أخطاء إملائية.
  السؤال "اسمك؟" → "هدير عبدالرحمن" = answer
  السؤال "خبراتك؟" → "مفيش" = answer (ده رد صريح)
  السؤال "إيميلك؟" → "مش معايا" = answer

**question** — العميل بيسأل، أو بيعترض، أو بيطلب مساعدة، أو مش فاهم. مش بيجاوب.
  السؤال "اسمك؟" → "ممكن اشوف اشكال ليها" = question
  السؤال "نوع السيرة؟" → "مش فاهمة الفرق" = question
  السؤال "الإضافات؟" → "ممكن انت تعرض عليا انجازات" = question
  السؤال "اسمك؟" → "بكام؟" = question

**needs_human** — زعلان، بيشتكي، طلب موظف صراحة، أو عايز حاجة إحنا مش بنعملها هنا.

⚠️ لو مش متأكد بين answer و question → اختار **question**. إننا نسأل تاني أرخص بكتير من إننا نطبع سؤال العميل في سيرته الذاتية.

═══ الرد (لما تكون question أو needs_human) ═══

- مصري بسيط، سطرين بحد أقصى، من غير رسميات زيادة.
- جاوب على سؤاله بجد — متتهربش ومتقولش "هوصّلك بزميل".
- **ممنوع تماماً تقول أي رقم أو سعر أو مدة مش مكتوبة في «الحقائق» تحت.** لو سأل عن حاجة مش موجودة فيها، قوله إن زميل هيوضحهاله وحدد kind = needs_human.
- متكررش السؤال في آخر ردك — النظام هيبعته لوحده بعدك.
- لو kind = answer سيب reply فاضية "".`;

const CorrectionOutputSchema = z.object({
  field: z
    .string()
    .describe(
      'Which collected field the client is correcting. One of: clientName, clientJobTitle, '
      + 'clientExperience, clientEducation, clientEmail, clientSkills, englishLevel, '
      + 'clientLinkedIn, achievements, clientCountry. Empty string if you cannot tell.',
    ),
  value: z.string().describe('The corrected value, exactly as the client gave it. Empty if unclear.'),
});
export type CorrectionOutput = z.infer<typeof CorrectionOutputSchema>;

/**
 * Work out which field a correction refers to, and the new value.
 *
 * Used only at the confirmation step, where the client has been shown their
 * collected data and told to say what is wrong. "دة مش اسمى، انا هدير عبدالرحمن"
 * has to become { field: clientName, value: "هدير عبدالرحمن" } — that exact
 * sentence was written by a real tester staring at a preview built from a
 * question stored as her name.
 *
 * Returns null when it cannot tell, and the caller then hands over to a human
 * rather than guessing which field to overwrite.
 */
export async function extractCorrection(
  collected: Record<string, string>,
  clientMessage: string,
): Promise<CorrectionOutput | null> {
  const shown = Object.entries(collected)
    .filter(([k, v]) => !k.startsWith('__') && v)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');

  const prompt = `العميل شاف البيانات اللي جمعناها منه وقال إن فيه حاجة غلط. حدد **أنهي حقل** بيصححه و**القيمة الجديدة**.

البيانات المعروضة عليه:
${shown}

رسالة العميل: ${clientMessage}

قواعد:
- ارجع اسم الحقل بالإنجليزي زي ما هو فوق بالظبط.
- القيمة الجديدة زي ما العميل كتبها بالظبط — متعيدش صياغة ومتضيفش حاجة.
- لو مش واضح أنهي حقل، أو العميل بيتكلم عن حاجة تانية خالص، سيب field فاضي "".
- لو العميل بيصحح أكتر من حقل، اختار الحقل الأوضح بس.`;

  const pool = getGeminiAiPool(GEMINI_MODELS[0]);
  const instances = pool.length ? pool : [ai];

  for (const instance of instances.slice(0, 2)) {
    try {
      const { output } = await instance.generate({ output: { schema: CorrectionOutputSchema }, prompt });
      if (!output?.field?.trim() || !output.value?.trim()) continue;
      return output;
    } catch (err) {
      console.warn('[funnel-assistant] correction failed', err instanceof Error ? err.message : err);
    }
  }
  return null;
}

/**
 * Decide whether the client's message answers the question, and draft a reply.
 *
 * Returns null on any failure — the caller then behaves exactly as it did
 * before this existed. A dead AI must never block a sale.
 */
export async function assistFunnelTurn(input: FunnelAssistInput): Promise<FunnelAssistOutput | null> {
  const prompt = [
    SYSTEM,
    '',
    '═══ الحقائق المسموح تقولها ═══',
    input.facts,
    '',
    '═══ الموقف ═══',
    `السؤال اللي إحنا سألناه: ${input.question}`,
    input.options?.length ? `الاختيارات المعروضة: ${input.options.join(' | ')}` : '',
    `رد العميل: ${input.clientMessage}`,
  ].filter(Boolean).join('\n');

  const pool = getGeminiAiPool(GEMINI_MODELS[0]);
  const instances = pool.length ? pool : [ai];

  // Two attempts across different keys, then give up. This sits in the webhook
  // hot path — a slow retry loop costs the client a reply.
  for (const instance of instances.slice(0, 2)) {
    try {
      const { output } = await instance.generate({
        output: { schema: FunnelAssistOutputSchema },
        prompt,
      });
      if (!output) continue;
      // A classification of "question" with nothing to say is useless — it would
      // re-ask with no explanation, which is what the funnel already did wrong.
      if (output.kind !== 'answer' && !output.reply.trim()) continue;
      return output;
    } catch (err) {
      console.warn('[funnel-assistant] attempt failed', err instanceof Error ? err.message : err);
    }
  }
  return null;
}
