import { NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { getBrandRegistry } from '@/lib/brands/server';
import { hasBuiltInBrain } from '@/lib/brands/knowledge';
import { loadBrandAiContext } from '@/lib/brands/brand-ai';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(request: Request, context: { params: Promise<{ brandId: string }> }) {
  const actor = await requireCapability(request, 'brands.manage');
  if (actor instanceof NextResponse) return actor;
  if (actor.role !== 'admin') return NextResponse.json({ error: 'للمدير فقط' }, { status: 403 });
  const id = (await context.params).brandId;
  const brand = (await getBrandRegistry()).find(b => b.id === id);
  if (!brand) return NextResponse.json({ error: 'البراند غير موجود' }, { status: 404 });
  if (hasBuiltInBrain(id)) return NextResponse.json({ builtIn: true });
  try {
    const { ready, catalogText, offersText, catalogCount, liveOfferCount } = await loadBrandAiContext(id, brand, { fresh: true });
    return NextResponse.json({ builtIn: false, ready, catalogText, offersText, catalogCount, liveOfferCount }, { headers: { 'Cache-Control': 'no-store' } });
  } catch { return NextResponse.json({ error: 'تعذر تحميل سياق الذكاء الاصطناعي' }, { status: 500 }); }
}
