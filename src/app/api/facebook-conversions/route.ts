import { NextRequest, NextResponse } from 'next/server';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { sendPurchaseEvent, sendLeadEvent } from '@/lib/facebook-conversions';
import { syncPurchasedClientsAudience } from '@/lib/facebook-audiences';

export async function POST(request: NextRequest) {
  const limited = rateLimit(getClientIp(request), { maxRequests: 10, windowMs: 60_000 });
  if (limited) return limited;

  try {
    const body = await request.json();
    const { action } = body;

    if (!action) {
      return NextResponse.json({ error: 'action مطلوب' }, { status: 400 });
    }

    switch (action) {
      case 'purchase': {
        const { phone, value, currency, ctwaClid } = body;
        if (!phone) {
          return NextResponse.json({ error: 'phone مطلوب' }, { status: 400 });
        }
        const result = await sendPurchaseEvent({ phone, value, currency, ctwaClid });
        return NextResponse.json(result);
      }

      case 'lead': {
        const { phone } = body;
        if (!phone) {
          return NextResponse.json({ error: 'phone مطلوب' }, { status: 400 });
        }
        const result = await sendLeadEvent({ phone });
        return NextResponse.json(result);
      }

      case 'sync-audience': {
        const result = await syncPurchasedClientsAudience();
        return NextResponse.json(result);
      }

      default:
        return NextResponse.json({ error: `إجراء غير معروف: ${action}` }, { status: 400 });
    }
  } catch (error) {
    console.error('Facebook conversions API error:', error);
    return NextResponse.json(
      { error: 'فشل في معالجة الطلب' },
      { status: 500 }
    );
  }
}
