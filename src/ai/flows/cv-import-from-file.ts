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
  clientExperience: z.string().describe('Experience as one line per role: title, company, from-to. Newest first.'),
  clientSkills: z.string().describe('Skills, comma separated. Empty if absent.'),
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
  const pool = getGeminiAiPool(GEMINI_MODELS[0]);
  const instances = pool.length ? pool : [ai];

  for (const instance of instances.slice(0, 2)) {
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
  return null;
}
