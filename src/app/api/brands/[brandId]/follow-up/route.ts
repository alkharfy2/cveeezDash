import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { getBrandRegistry } from '@/lib/brands/server';
import { readBrandFollowUp, saveBrandFollowUp } from '@/lib/brands/follow-up-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const deps = () => ({ db: getAdminDb(), brandExists: async (id: string) => (await getBrandRegistry()).some(b => b.id === id) });
const body = z.object({ action: z.literal('save'), followUp: z.unknown() });
function fail(e: unknown) {
  const message = e instanceof z.ZodError ? e.issues[0]?.message ?? 'البيانات غير صحيحة' : e instanceof RangeError ? e.message : 'تعذر حفظ إعدادات المتابعة';
  return NextResponse.json({ error: message }, { status: e instanceof z.ZodError || e instanceof RangeError ? 400 : 500 });
}

export async function GET(request: Request, context: { params: Promise<{ brandId: string }> }) {
  const actor = await requireCapability(request, 'brands.manage');
  if (actor instanceof NextResponse) return actor;
  try { return NextResponse.json(await readBrandFollowUp(deps(), actor, (await context.params).brandId), { headers: { 'Cache-Control': 'no-store' } }); }
  catch (e) { return fail(e); }
}

export async function POST(request: Request, context: { params: Promise<{ brandId: string }> }) {
  const actor = await requireCapability(request, 'brands.manage');
  if (actor instanceof NextResponse) return actor;
  try {
    const input = body.parse(await request.json());
    return NextResponse.json(await saveBrandFollowUp(deps(), actor, (await context.params).brandId, input.followUp));
  } catch (e) { return fail(e); }
}
