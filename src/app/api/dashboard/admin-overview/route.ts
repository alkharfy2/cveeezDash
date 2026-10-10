import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireCapability } from '@/lib/api-auth';
import { buildAdminOverview, type AdminOverview } from '@/lib/server/admin-overview';

export const maxDuration = 30;

// AdminDashboard بيتعرض للأدمن بس (dashboard/page.tsx) — الـ API بنفس الحد: الفواتير وإيراد الشركة كله.

// كاش قصير في الذاكرة: الصفحة الرئيسية بتتفتح كتير في اليوم من كذا أدمن، والأرقام
// «كل الوقت» ما بتتغيّرش بالثانية. 60 ثانية كفاية وبتشيل 90%+ من التجميعات.
let cache: { at: number; data: AdminOverview } | null = null;
const TTL_MS = 60_000;

export async function GET(request: NextRequest) {
  const op = await requireCapability(request, 'finance.dailyProfits');
  if (op instanceof NextResponse) return op;

  const fresh = request.nextUrl.searchParams.get('fresh') === '1';
  try {
    if (!cache || fresh || Date.now() - cache.at > TTL_MS) {
      cache = { at: Date.now(), data: await buildAdminOverview(getAdminDb()) };
    }
    return NextResponse.json(cache.data, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[dashboard/admin-overview]', error);
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
