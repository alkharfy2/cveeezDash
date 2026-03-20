import { NextRequest, NextResponse } from 'next/server';
import { runVisualQc } from '@/ai/flows/visual-qc';

export async function POST(request: NextRequest) {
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
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'حدث خطأ أثناء فحص الجودة البصري' },
      { status: 500 }
    );
  }
}
