import { NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { getBrandRegistry } from '@/lib/brands/server';
import { brandIdSchema } from '@/lib/brands/mutations';
import { brandMetaCredentials } from '@/lib/brands/ads-store';
import { buildAdsPerformance, metaSpendLookup } from '@/lib/brands/ads-performance';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Admin only (money + spend). Runs on a click; reads the period's ad-attributed threads and its sales. */
export async function GET(request: Request, context: { params: Promise<{ brandId: string }> }) {
  const actor = await requireCapability(request, 'brands.manage');
  if (actor instanceof NextResponse) return actor;
  if (actor.role !== 'admin') return NextResponse.json({ error: 'أداء الإعلانات للمدير فقط' }, { status: 403 });
  const id = brandIdSchema.safeParse((await context.params).brandId);
  if (!id.success || !(await getBrandRegistry()).some(b => b.id === id.data)) return NextResponse.json({ error: 'البراند غير موجود' }, { status: 400 });
  const days = Number(new URL(request.url).searchParams.get('days'));
  if (![1, 7, 30].includes(days)) return NextResponse.json({ error: 'المدة 1 أو 7 أو 30 يوم' }, { status: 400 });
  try {
    const db = getAdminDb();
    const to = Date.now();
    // The brand's own token once saved; until then cveeez keeps the server's existing Meta token.
    const token = (await brandMetaCredentials(db, id.data))?.token || (id.data === 'cveeez' ? process.env.FACEBOOK_ACCESS_TOKEN?.trim() : undefined);
    const report = await buildAdsPerformance(db, id.data, to - days * 86_400_000, to, token ? metaSpendLookup(token) : undefined);
    return NextResponse.json({ ...report, spendSource: token ? 'meta' : 'none' }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[brands/ads-performance] failed', e);
    return NextResponse.json({ error: 'تعذر تجهيز التقرير' }, { status: 500 });
  }
}
