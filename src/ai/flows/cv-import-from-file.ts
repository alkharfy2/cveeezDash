'use server';
/**
 * @fileOverview Read a client's existing CV file and pull the funnel's fields out of it.
 *
 * The funnel opens with "عندك سيرة ذاتية قديمة؟ لو ابعتهالي هوفّر عليك أسئلة
 * كتير". Before this existed we accepted the file, stored a reference, and then
 * asked every question anyway — a real tester answered "موجود برده في الـ CV
 * اللي بعتهولك" three times in a row. Breaking that promise is worse than never
 * making it: the client has already done the work and we ignore it.
 *
 * ONE Gemini call, file straight in. The two-step alternative (OCR to text, then
 * structure the text) costs двa calls, loses layout information that helps
 * separate a job title from a company name, and duplicates the extraction logic
 * that already lives in /api/extract-text.
 */

import { z } from 'genkit';
import { ai, GEMINI_MODELS, getGeminiAiPool } from '@/ai/genkit';

const CvFileImportOutputSchema = z.object({
  clientName: z.string().describe('Full name exactly as written on the CV. Empty if absent.'),
  clientJobTitle: z.string().describe('Target or most recent job title. Empty if absent.'),
  clientEmail: z.string().describe('Email address. Empty if absent.'),
  clientPhone: z.string().describe('Phone number. Empty if absent.'),
  clientEducation: z.string().describe('Education as one line per qualification: degree, institution, years.'),
  /**
   * KEEP THE BULLETS. "One line per role" threw away the entire body of the
   * CV: a real client's document listed seven roles with ~25 accomplishment
   * bullets under them, and every bullet was discarded at extraction — the
   * generated CV came out as a list of employers with nothing said about the
   * work. Those bullets ARE the product.
   */
  clientExperience: z.string().describe(
    'Experience, newest first. For each role write a header line as '
    + '"Job Title | Company | From - To", then each accomplishment on its own '
    + 'line starting with "- ". Copy every bullet the CV gives; do not '
    + 'summarise, merge or drop any.',
  ),
  // ONE PER LINE, like education and experience above — not comma separated.
  // Asking for commas loses the boundaries whenever a skill contains one, and
  // real ones constantly do: "Preparing bid documents, rules, and
  // specifications" came back as three skills, one of which was "rules".
  clientSkills: z.string().describe(
    'Skills, ONE PER LINE. A single skill often contains commas — keep it on its '
    + 'own line and never break it apart. Empty if absent.',
  ),
  clientLinkedIn: z.string().describe('LinkedIn URL. Empty if absent.'),
  clientCountry: z.string().describe('Country of residence. Empty if absent.'),
  englishLevel: z.string().describe('English level as stated on the CV. Empty if absent.'),
  achievements: z.string().describe('Quantified achievements. Empty if absent.'),
  isCv: z.boolean().describe('False when the file is not a CV at all (a receipt, an ID, a random photo).'),
});
export type CvFileImportOutput = z.infer<typeof CvFileImportOutputSchema>;

const PROMPT = `اقرأ ملف السيرة الذاتية المرفق واستخرج البيانات دي بالظبط زي ما هي مكتوبة.

قواعد صارمة:
- **ممنوع تخترع أي حاجة.** لو معلومة مش موجودة في الملف، سيب الحقل فاضي "".
- انقل النص زي ما هو — متترجمش ومتعيدش صياغة. لو السيرة إنجليزي سيبها إنجليزي.
- الخبرات: كل وظيفة في سطر — المسمى، الشركة، من سنة لسنة. الأحدث الأول.
- التعليم: كل مؤهل في سطر — الدرجة، الجهة، السنة.
- \`isCv\`: حطها false لو الملف مش سيرة ذاتية أصلاً (إيصال، بطاقة، صورة عشوائية).

الملف مرفق.`;

/**
 * Extract the funnel's fields from a CV file.
 *
 * Returns null on failure rather than throwing — a failed import must degrade
 * to "ask the questions normally", never to a broken conversation.
 */
export async function importCvFromFile(
  fileBase64: string,
  mimeType: string,
): Promise<CvFileImportOutput | null> {
  // ⚠️ THIS CALL CARRIES A PROMISE. The funnel asks for the old CV with
  // «لو ابعتهالي هوفّر عليك أسئلة كتير ⚡» — so when this returns null the client
  // is asked for their job title, experience, education and email one by one
  // anyway, right after uploading a file containing all of it. That happened
  // live on 2026-08-04 (conversation 201068361156: "ما انا بعتلك ال cv القديم
  // في كل الخبرات" … "ايه ده") during the documented window where Gemini key #1
  // was dead and key #2 was free-tier limited — and this function only ever
  // tried the FIRST TWO keys of the PRIMARY model, with no other model and no
  // other provider. Two dead keys were enough to break the promise every time.
  //
  // Now: every key on the primary model, then every key on the fallback model.
  // Still degrades to normal questions if all of them fail — but it no longer
  // gives up while a working combination sits unused.
  const seen = new Set<unknown>();
  const instances = [
    ...getGeminiAiPool(GEMINI_MODELS[0]),
    ...(GEMINI_MODELS[1] ? getGeminiAiPool(GEMINI_MODELS[1]) : []),
  ].filter((i) => (seen.has(i) ? false : (seen.add(i), true)));
  if (!instances.length) instances.push(ai);

  for (const instance of instances) {
    try {
      const { output } = await instance.generate({
        output: { schema: CvFileImportOutputSchema },
        prompt: [
          { text: PROMPT },
          { media: { url: `data:${mimeType};base64,${fileBase64}`, contentType: mimeType } },
        ],
      });
      if (!output) continue;
      // A file that isn't a CV must not silently populate the profile with
      // whatever the model hallucinated off a receipt.
      if (!output.isCv) return { ...output, isCv: false };
      return output;
    } catch (err) {
      console.warn('[cv-import] attempt failed', err instanceof Error ? err.message : err);
    }
  }
  // Loud on purpose: every silent null here is a client who uploaded their CV and
  // is about to be asked everything it already contains.
  console.error(
    `[cv-import] ALL ${instances.length} Gemini attempts failed — the client will be asked for data `
    + 'they already uploaded. Check the Gemini keys/billing.',
  );
  return null;
}
