import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { tallyRatings, settleRatings, conversationVerdict } from '@/lib/conversation-rating';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/moderator-ratings?month=YYYY-MM
 *
 * تقييمات المحادثات لكل مودريتور في شهر — **للمالك والإدارة بس**.
 *
 * قرار المالك صريح: «ويظهرلي أنا بس التقييمات بتاعت كل مودريتور». التقييم أداة
 * إدارية، ولو المودريتور شافها لحظة بلحظة هتتحول للعب على المعيار بدل الشغل.
 * المودريتور بيشوف **الأثر المالي** بس في صفحة المرتب (بند «تقييم المحادثات»)،
 * زي أي بند تاني — عشان مايتفاجئش بخصم مالوش تفسير.
 */
const VIEWER_ROLES = new Set(['admin', 'team_leader', 'moderator_manager']);

export async function GET(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (!VIEWER_ROLES.has(op.role)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const month = request.nextUrl.searchParams.get('month') || new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return NextResponse.json({ error: 'bad-month' }, { status: 400 });
  }

  try {
    const db = getAdminDb();
    const [y, m] = month.split('-').map(Number);
    const from = Timestamp.fromMillis(Date.UTC(y, m - 1, 1));
    const to = Timestamp.fromMillis(Date.UTC(y, m, 1));

    const snap = await db.collection('conversation_quality')
      .where('createdAt', '>=', from)
      .where('createdAt', '<', to)
      .get();

    // تجميع لكل مودريتور. بنحتفظ بأسوأ 5 محادثات لكل واحد عشان المدير يقدر
    // يفتحها ويشوف بنفسه — رقم مجرّد من غير أمثلة مش قابل للتصرف فيه.
    interface Bucket {
      uid: string;
      name: string;
      rows: Array<{ aiScore?: number | null; clientRating?: number | null }>;
      worst: Array<{ conversationId: string; score: number; summary: string; hasSale: boolean }>;
    }
    const byMod = new Map<string, Bucket>();

    for (const d of snap.docs) {
      const q = d.data();
      const uid = (q.moderatorId as string) || '';
      if (!uid) continue;
      const b = byMod.get(uid) ?? {
        uid,
        name: (q.moderatorName as string) || 'غير معروف',
        rows: [],
        worst: [],
      };
      const aiScore = (q.scores as { score?: number } | undefined)?.score ?? null;
      const clientRating = typeof q.clientRating === 'number' ? q.clientRating : null;
      b.rows.push({ aiScore, clientRating });
      if (conversationVerdict({ aiScore, clientRating }) === 'negative') {
        b.worst.push({
          conversationId: (q.conversationId as string) || '',
          score: aiScore ?? 0,
          summary: (q.scores as { summary?: string } | undefined)?.summary || '',
          hasSale: q.hasSale === true,
        });
      }
      byMod.set(uid, b);
    }

    const moderators = [...byMod.values()].map((b) => {
      const totals = tallyRatings(b.rows);
      const settlement = settleRatings(totals);
      return {
        uid: b.uid,
        name: b.name,
        ...totals,
        ...settlement,
        worst: b.worst.sort((a, c) => a.score - c.score).slice(0, 5),
      };
    }).sort((a, c) => a.netUnits - c.netUnits); // الأسوأ الأول — هو اللي محتاج تدخل

    return NextResponse.json({
      month,
      moderators,
      // إجمالي المحادثات اللي لسه ما اتقيّمتش مش موجود هنا: المستندات دي بتتكتب
      // **بعد** التقييم، فالغياب مش قابل للقياس منها. الكرون بيرجّع `remaining`.
      totalRated: moderators.reduce((s, x) => s + x.rated, 0),
    });
  } catch (err) {
    console.error('[moderator-ratings] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
