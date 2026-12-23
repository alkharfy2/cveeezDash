import { NextRequest, NextResponse } from 'next/server';
import { FALLBACK_GEMINI_MODEL } from '@/ai/genkit';
import { ai } from '@/ai/genkit';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { requireStaff } from '@/lib/api-auth';
import { docxText } from '@/lib/sanad/funnel/docx-text';
import Groq from 'groq-sdk';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** Groq Vision OCR (fallback for images when Gemini is down). */
async function extractTextWithGroqVision(dataUrl: string, prompt: string): Promise<string | null> {
  const apiKey = (process.env.GROQ_API_KEY || '').trim();
  if (!apiKey) return null;
  try {
    const groq = new Groq({ apiKey });
    const completion = await groq.chat.completions.create({
      model: 'meta-llama/llama-4-scout-17b-16e-instruct',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: dataUrl } },
          ],
        },
      ],
      temperature: 0.1,
      max_completion_tokens: 2048,
    });
    return (completion.choices[0]?.message?.content || '').trim() || null;
  } catch (err) {
    console.warn('[extract-text] Groq vision failed', err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * API endpoint لاستخراج النص من الملفات باستخدام Gemini AI
 */
export async function POST(request: NextRequest) {
  const limited = rateLimit(getClientIp(request), { maxRequests: 10, windowMs: 60_000 });
  if (limited) return limited;

  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;

  try {
    const formData = await request.formData();
    const file = formData.get('file') as File;

    if (!file) {
      return NextResponse.json(
        { error: 'لم يتم إرفاق ملف' },
        { status: 400 }
      );
    }

    const fileType = file.type.toLowerCase();
    const fileName = file.name.toLowerCase();

    let extractedText = '';

    // Word Documents
    if (
      fileType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      fileName.endsWith('.docx')
    ) {
      // The bounded reader Sanad uses for customers' files: a crafted .docx keeps mammoth's parser busy for minutes and blocks the server.
      extractedText = docxText(new Uint8Array(await file.arrayBuffer()), { minChars: 1, maxChars: 200_000 }) ?? '';
    }
    // Text Files
    else if (fileType === 'text/plain' || fileName.endsWith('.txt')) {
      extractedText = await file.text();
    }
    // PDF and Images - use Gemini Vision
    else if (
      fileType === 'application/pdf' ||
      fileType.startsWith('image/') ||
      fileName.endsWith('.pdf') ||
      fileName.endsWith('.png') ||
      fileName.endsWith('.jpg') ||
      fileName.endsWith('.jpeg') ||
      fileName.endsWith('.webp')
    ) {
      const arrayBuffer = await file.arrayBuffer();
      const base64 = Buffer.from(arrayBuffer).toString('base64');
      const mimeType = file.type || 'application/pdf';

      const ocrPrompt = `استخرج جميع النصوص من هذا المستند (PDF أو صورة).

قواعد مهمة:
- استخرج كل النصوص الموجودة
- احتفظ بالتنسيق الأساسي (فقرات وفواصل سطور)
- لا تضف أي تعليقات أو شروحات
- فقط النص المستخرج

النص:`;

      // Primary: Gemini Vision. On failure (503/quota) fall back to Groq Vision
      // for images (Groq can't take raw PDFs, so a PDF failure surfaces as-is).
      try {
        const result = await ai.generate({
          // The shared FALLBACK model: a vision-capable, cheap tier. Pinned
          // 2.5-flash-lite here until Google began 404ing the whole 2.5 line
          // for newer keys, ahead of its 2026-10-16 retirement.
          model: FALLBACK_GEMINI_MODEL,
          prompt: [
            { text: ocrPrompt },
            { media: { url: `data:${mimeType};base64,${base64}`, contentType: mimeType } },
          ],
          config: { temperature: 0.1 },
        });
        extractedText = result.text || '';
      } catch (gemErr) {
        console.warn('[extract-text] Gemini failed; trying Groq vision:', gemErr instanceof Error ? gemErr.message : gemErr);
        if (mimeType.startsWith('image/')) {
          extractedText = (await extractTextWithGroqVision(`data:${mimeType};base64,${base64}`, ocrPrompt)) || '';
        }
        if (!extractedText) throw gemErr;
      }
    } else {
      return NextResponse.json(
        { error: 'نوع الملف غير مدعوم. الأنواع المدعومة: PDF, Word, صور, ملفات نصية' },
        { status: 400 }
      );
    }

    if (!extractedText || extractedText.trim().length < 10) {
      return NextResponse.json(
        { error: 'لم يتم استخراج نص كافٍ من الملف' },
        { status: 400 }
      );
    }

    return NextResponse.json({
      text: extractedText.trim(),
      success: true,
    });
  } catch (error: any) {
    console.error('Error in extract-text API:', error);
    return NextResponse.json(
      { error: error.message || 'فشل في استخراج النص' },
      { status: 500 }
    );
  }
}
