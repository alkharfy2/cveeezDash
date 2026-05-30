import { NextRequest, NextResponse } from 'next/server';
import { getWhatsAppAnalytics } from '@/lib/whatsapp-firestore';
import { requireOperator } from '@/lib/api-auth';

// GET /api/whatsapp/analytics?start=2025-01-01&end=2025-01-31
export async function GET(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const searchParams = request.nextUrl.searchParams;
    const startStr = searchParams.get('start');
    const endStr = searchParams.get('end');

    const startDate = startStr ? new Date(startStr) : undefined;
    const endDate = endStr ? new Date(endStr) : undefined;

    // Validate dates if provided
    if (startDate && isNaN(startDate.getTime())) {
      return NextResponse.json({ error: 'تاريخ البداية غير صالح' }, { status: 400 });
    }
    if (endDate && isNaN(endDate.getTime())) {
      return NextResponse.json({ error: 'تاريخ النهاية غير صالح' }, { status: 400 });
    }

    const analytics = await getWhatsAppAnalytics(startDate, endDate);
    return NextResponse.json(analytics);
  } catch (error) {
    console.error('Error fetching WhatsApp analytics:', error);
    return NextResponse.json({ error: 'فشل في جلب الإحصائيات' }, { status: 500 });
  }
}
