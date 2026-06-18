import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getDb } from '@/lib/whatsapp/db';

// GET /api/whatsapp/experiment-stats
// Paid-conversion comparison for the WhatsApp A/B experiments. Read-only.
// - AI-only split:      experimentBucket = ai_only | control
// - Price-strategy split: priceStrategyBucket = packages | budget
export async function GET(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  try {
    const db = getDb();

    // conversationId → total paid revenue (a conversation "converted" if present here).
    const paidByConv = new Map<string, number>();
    const salesSnap = await db.collection('sales').where('paymentStatus', '==', 'paid').get();
    salesSnap.forEach((d) => {
      const s = d.data();
      const cid = s.conversationId as string | undefined;
      if (!cid) return;
      paidByConv.set(cid, (paidByConv.get(cid) || 0) + (Number(s.finalAmount) || 0));
    });

    async function bucketStats(field: string, value: string) {
      const snap = await db.collection('whatsapp_conversations').where(field, '==', value).get();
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
        bucket: value,
        total,
        converted,
        conversionRate: total > 0 ? converted / total : 0,
        revenue,
        avgRevenuePerConversation: total > 0 ? revenue / total : 0,
      };
    }

    const [aiOnly, control, packages, budget] = await Promise.all([
      bucketStats('experimentBucket', 'ai_only'),
      bucketStats('experimentBucket', 'control'),
      bucketStats('priceStrategyBucket', 'packages'),
      bucketStats('priceStrategyBucket', 'budget'),
    ]);

    return NextResponse.json({
      aiOnly,
      control,
      priceStrategy: { packages, budget },
      generatedAt: new Date().toISOString(),
    });
  } catch (e) {
    console.error('experiment-stats error:', e);
    return NextResponse.json({ error: 'فشل حساب إحصائيات التجربة' }, { status: 500 });
  }
}
