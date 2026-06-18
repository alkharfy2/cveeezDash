import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getDb } from '@/lib/whatsapp/db';

// GET /api/whatsapp/experiment-stats
// Paid-conversion comparison for the "AI-only selling" A/B test:
// for each bucket (ai_only vs control) → total conversations, how many converted
// (have at least one PAID sale), conversion rate, and revenue. Read-only.
export async function GET(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  try {
    const db = getDb();

    // conversationId → total paid revenue (a conversation counts as "converted" if present here).
    const paidByConv = new Map<string, number>();
    const salesSnap = await db.collection('sales').where('paymentStatus', '==', 'paid').get();
    salesSnap.forEach((d) => {
      const s = d.data();
      const cid = s.conversationId as string | undefined;
      if (!cid) return;
      paidByConv.set(cid, (paidByConv.get(cid) || 0) + (Number(s.finalAmount) || 0));
    });

    async function bucketStats(bucket: 'ai_only' | 'control') {
      const snap = await db
        .collection('whatsapp_conversations')
        .where('experimentBucket', '==', bucket)
        .get();
      let total = 0;
      let converted = 0;
      let revenue = 0;
      snap.forEach((d) => {
        total += 1;
        const rev = paidByConv.get(d.id);
        if (rev !== undefined) {
          converted += 1;
          revenue += rev;
        }
      });
      return {
        bucket,
        total,
        converted,
        conversionRate: total > 0 ? converted / total : 0,
        revenue,
        avgRevenuePerConversation: total > 0 ? revenue / total : 0,
      };
    }

    const [aiOnly, control] = await Promise.all([bucketStats('ai_only'), bucketStats('control')]);
    return NextResponse.json({ aiOnly, control, generatedAt: new Date().toISOString() });
  } catch (e) {
    console.error('experiment-stats error:', e);
    return NextResponse.json({ error: 'فشل حساب إحصائيات التجربة' }, { status: 500 });
  }
}
