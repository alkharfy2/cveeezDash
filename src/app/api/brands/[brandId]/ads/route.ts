import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { getBrandRegistry, invalidateBrandRegistry } from '@/lib/brands/server';
import { readBrandAds, saveBrandAds, setBrandMetaToken, clearBrandMetaToken, testBrandMeta, sendBrandTestEvent } from '@/lib/brands/ads-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const deps = () => ({ db: getAdminDb(), brandExists: async (id: string) => (await getBrandRegistry()).some(b => b.id === id) });
const body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('save'), ads: z.unknown() }),
  z.object({ action: z.literal('setToken'), token: z.unknown() }),
  z.object({ action: z.literal('clearToken') }),
  z.object({ action: z.literal('test') }),
  z.object({ action: z.literal('testEvent'), code: z.unknown(), event: z.unknown() }),
]);
function fail(e: unknown) {
  const message = e instanceof z.ZodError ? e.issues[0]?.message ?? 'البيانات غير صحيحة' : e instanceof RangeError ? e.message : 'تعذر حفظ إعدادات الإعلانات';
  return NextResponse.json({ error: message }, { status: e instanceof z.ZodError || e instanceof RangeError ? 400 : 500 });
}

export async function GET(request: Request, context: { params: Promise<{ brandId: string }> }) {
  const actor = await requireCapability(request, 'brands.manage');
  if (actor instanceof NextResponse) return actor;
  try { return NextResponse.json(await readBrandAds(deps(), actor, (await context.params).brandId), { headers: { 'Cache-Control': 'no-store' } }); }
  catch (e) { return fail(e); }
}

export async function POST(request: Request, context: { params: Promise<{ brandId: string }> }) {
  const actor = await requireCapability(request, 'brands.manage');
  if (actor instanceof NextResponse) return actor;
  try {
    const id = (await context.params).brandId;
    const input = body.parse(await request.json());
    if (input.action === 'test') return NextResponse.json(await testBrandMeta(deps(), actor, id));
    if (input.action === 'testEvent') return NextResponse.json(await sendBrandTestEvent(deps(), actor, id, { code: input.code, event: input.event }));
    const result = input.action === 'save' ? await saveBrandAds(deps(), actor, id, input.ads)
      : input.action === 'setToken' ? await setBrandMetaToken(deps(), actor, id, input.token)
      : await clearBrandMetaToken(deps(), actor, id);
    invalidateBrandRegistry();
    return NextResponse.json(result);
  } catch (e) { return fail(e); }
}
