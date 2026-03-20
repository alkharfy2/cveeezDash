import { NextRequest, NextResponse } from 'next/server';
import { ai } from '@/ai/genkit';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import mammoth from 'mammoth';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * API endpoint لاستخراج النص من الملفات باستخدام Gemini AI
 */
export async function POST(request: NextRequest) {
  const limited = rateLimit(getClientIp(request), { maxRequests: 10, windowMs: 60_000 });
  if (limited) return limited;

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
      const arrayBuffer = await file.arrayBuffer();
      const result = await mammoth.extractRawText({ arrayBuffer });
      extractedText = result.value.trim();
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

      const result = await ai.generate({
        model: 'googleai/gemini-2.0-flash',
        prompt: [
          {
            text: `استخرج جميع النصوص من هذا المستند (PDF أو صورة).

قواعد مهمة:
- استخرج كل النصوص الموجودة
- احتفظ بالتنسيق الأساسي (فقرات وفواصل سطور)
- لا تضف أي تعليقات أو شروحات
- فقط النص المستخرج

النص:`,
          },
          {
            media: {
              url: `data:${mimeType};base64,${base64}`,
              contentType: mimeType,
            },
          },
        ],
        config: {
          temperature: 0.1,
        },
      });

      extractedText = result.text || '';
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
