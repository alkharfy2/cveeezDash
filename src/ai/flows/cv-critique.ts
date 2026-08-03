'use server';
/**
 * @fileOverview A short, honest critique of the CV the client already has.
 *
 * ─── WHY ────────────────────────────────────────────────────────────────────
 *
 * Across 100 conversations that ended in a paid sale, this is the single
 * strongest thing anyone on the team ever did. One transcript (201050381230)
 * went from first message to payment in 47 MINUTES — the fastest close in the
 * corpus — and the message that did it was an unprompted teardown of the CV he
 * had just sent:
 *
 *   "أول حاجة، حضرتك عندك خبرة محترمة جداً (15+ سنة) بس بصراحة، السيرة الذاتية
 *    الحالية مش بتعكس القيمة دي... في 5 أخطاء قاتلة محتاجة تتعدّل:
 *    ▪️ الـ Objective بيقلّل من قيمتك...
 *    ▪️ تواريخ متداخلة — شركة Depak (2009-2012) متداخلة مع مشروع APP..."
 *
 * He replied "تفاصيل" and bought. The same move closed 201028601799 after she
 * had already objected on price.
 *
 * It works because it is the only thing in the whole conversation that PROVES
 * we read their file. 59% of buyers ask to see samples and 6% ask outright
 * whether we can be trusted; a critique answers both without showing anyone
 * else's CV. And it costs one call on a file we have already downloaded and
 * parsed for the import.
 *
 * ─── THE ONE RULE ───────────────────────────────────────────────────────────
 *
 * Every point must be traceable to something visible in THEIR file. A generic
 * "your summary is weak" reads as a form letter and destroys the exact trust
 * the move exists to build — and an invented fault ("your dates overlap" when
 * they don't) is worse than saying nothing at all.
 */

import { z } from 'genkit';
import { ai, GEMINI_MODELS, getGeminiAiPool } from '@/ai/genkit';

const CvCritiqueOutputSchema = z.object({
  worthSending: z
    .boolean()
    .describe(
      'False when the file is too thin, too damaged, or too good to critique honestly. '
      + 'A weak critique is worse than none.',
    ),
  strength: z
    .string()
    .describe('One genuine thing that is good about them or their CV, quoted from the file. Egyptian Arabic.'),
  issues: z
    .array(z.string())
    .max(4)
    .describe(
      'Two to four CONCRETE faults, each naming something actually in the file — a job title, '
      + 'a date, a section. Egyptian Arabic, one line each, no preamble.',
    ),
});
export type CvCritiqueOutput = z.infer<typeof CvCritiqueOutputSchema>;

const PROMPT = `انت خبير سير ذاتية مصري. العميل بعتلك السيرة بتاعته وانت هتقوله بصراحة إيه اللي فيها محتاج شغل.

ده أول تعامل معاه وهو لسه مدفعش. الهدف إنه يحس إن حد **فعلاً قرأ ملفه** — مش رد جاهز.

═══ قواعد ═══

1. **كل ملاحظة لازم تكون من الملف نفسه.** اذكر مسمى وظيفي حقيقي، أو سنة، أو قسم موجود عنده. ممنوع كلام عام زي "الملخص ضعيف" من غير ما تقول ضعيف ليه.
2. **ابدأ بحاجة كويسة حقيقية** — خبرة، تخصص، مدة شغل، شهادة. لو مفيش حاجة كويسة تتقال بصدق، حط worthSending = false.
3. من ٢ لـ ٤ ملاحظات بس. أكتر من كده بيبقى إحباط مش نصيحة.
4. مصري بسيط، سطر لكل ملاحظة، من غير مقدمات.
5. **ممنوع تذكر أي سعر أو مدة تسليم أو عرض.** النظام بيقول الكلام ده لوحده.
6. لو الملف مش سيرة ذاتية أصلاً، أو مش مقروء، أو قصير أوي إن مفيش حاجة تتقال — worthSending = false وسيب الباقي فاضي.
7. متقولش إن السيرة "وحشة" أو "مش هتعدي". اتكلم عن اللي ممكن يتحسن، مش عن فشله.

الملف مرفق.`;

/**
 * Critique the client's existing CV and return the message to send — or null.
 *
 * One async export, because 'use server' modules may only export async
 * functions. Returns null on any failure: this is a bonus that helps a sale
 * along, never something the funnel waits on.
 */
export async function critiqueCvMessage(
  fileBase64: string,
  mimeType: string,
): Promise<string | null> {
  const pool = getGeminiAiPool(GEMINI_MODELS[0]);
  const instances = pool.length ? pool : [ai];

  for (const instance of instances.slice(0, 2)) {
    try {
      const { output } = await instance.generate({
        output: { schema: CvCritiqueOutputSchema },
        prompt: [
          { text: PROMPT },
          { media: { url: `data:${mimeType};base64,${fileBase64}`, contentType: mimeType } },
        ],
      });
      if (!output) continue;
      if (!output.worthSending || output.issues.length < 2) return null;
      return format(output);
    } catch (err) {
      console.warn('[cv-critique] attempt failed', err instanceof Error ? err.message : err);
    }
  }
  return null;
}

/** Render the critique as the message the client actually receives. */
function format(c: CvCritiqueOutput): string {
  return [
    `قريت سيرتك ✅ ${c.strength}`,
    '',
    'بصراحة، دي الحاجات اللي شايف إنها محتاجة شغل:',
    ...c.issues.map((i) => `▪️ ${i}`),
    '',
    'هظبطهملك كلهم — نكمل؟',
  ].join('\n');
}
