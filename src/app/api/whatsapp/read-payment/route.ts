import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { analyzeAndProcessPayment } from '@/lib/payment-analyzer';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * POST /api/whatsapp/read-payment
 * Manual trigger for payment screenshot analysis.
 * Body: { imageUrl, conversationId, messageId }
 */
export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const body = await request.json();
    const { imageUrl, conversationId, messageId } = body;

    if (!imageUrl || !conversationId || !messageId) {
      return NextResponse.json(
        { error: 'الحقول المطلوبة: imageUrl, conversationId, messageId' },
        { status: 400 }
      );
    }

    const result = await analyzeAndProcessPayment({ imageUrl, conversationId, messageId });
    return NextResponse.json(result);
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : 'خطأ في تحليل إيصال الدفع';
    console.error('Read payment error:', error);
    return NextResponse.json({ success: false, error: errMsg }, { status: 500 });
  }
}
