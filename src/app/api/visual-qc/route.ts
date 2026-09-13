import { NextRequest, NextResponse } from 'next/server';
import { runVisualQc } from '@/ai/flows/visual-qc';
import { isGeminiQuotaError } from '@/ai/gemini-rotation';
import { requireStaff } from '@/lib/api-auth';

export async function POST(request: NextRequest) {
  const staff = await requireStaff(request);
  if (staff instanceof NextResponse) return staff;

  try {
    const body = await request.json();

    const { fileUrl, fileType, clientName, clientJobTitle, clientEmail, clientPhone } = body;

    if (!fileUrl || !clientName) {
      return NextResponse.json(
        { error: 'بيانات ناقصة — يجب توفير رابط الملف واسم العميل.' },
        { status: 400 }
      );
    }

    const result = await runVisualQc({
      fileUrl,
      fileType: fileType || 'pdf',
      clientName,
      clientJobTitle: clientJobTitle || '',
      clientEmail: clientEmail || '',
      clientPhone: clientPhone || '',
    });

    return NextResponse.json({ result, error: null });
  } catch (err) {
    console.error('Visual-QC error:', err);
    // Every Gemini key + the lite model are out of quota — give a clear, actionable
    // Arabic message instead of the raw English RESOURCE_EXHAUSTED dump.
    if (isGeminiQuotaError(err)) {
      return NextResponse.json(
        { error: 'تم استهلاك حصة فحص الـ AI مؤقتاً (Gemini). من فضلك جرّب الفحص تاني بعد دقيقة أو دقيقتين.' },
        { status: 429 }
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'حدث خطأ أثناء فحص الجودة البصري' },
      { status: 500 }
    );
  }
}
