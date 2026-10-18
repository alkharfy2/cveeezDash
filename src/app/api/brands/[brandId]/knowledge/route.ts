import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { getBrandRegistry } from '@/lib/brands/server';
import { readBrandKnowledge, saveBrandMemory, saveBrandOffer, archiveBrandOffer } from '@/lib/brands/knowledge-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const deps = () => ({ db: getAdminDb(), brandExists: async (id: string) => (await getBrandRegistry()).some(b => b.id === id) });
const body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('memory'), memory: z.unknown() }),
  z.object({ action: z.literal('offer'), offer: z.unknown() }),
  z.object({ action: z.literal('archiveOffer'), id: z.string().min(1).max(60) }),
]);
function fail(e: unknown) {
  const message = e instanceof z.ZodError ? e.issues[0]?.message ?? 'البيانات غير صحيحة' : e instanceof RangeError ? e.message : 'تعذر حفظ ذاكرة البراند';
  return NextResponse.json({ error: message }, { status: e instanceof z.ZodError || e instanceof RangeError ? 400 : 500 });
}

// GET → { memory, offers } (archived offers included; screens hide them).
export async function GET(request: Request, context: { params: Promise<{ brandId: string }> }) {
  const actor = await requireCapability(request, 'brands.manage');
  if (actor instanceof NextResponse) return actor;
  try { return NextResponse.json(await readBrandKnowledge(deps(), actor, (await context.params).brandId), { headers: { 'Cache-Control': 'no-store' } }); }
  catch (e) { return fail(e); }
}

// POST { action: 'memory', memory } | { action: 'offer', offer } | { action: 'archiveOffer', id }
export async function POST(request: Request, context: { params: Promise<{ brandId: string }> }) {
  const actor = await requireCapability(request, 'brands.manage');
  if (actor instanceof NextResponse) return actor;
  try {
    const input = body.parse(await request.json());
    const id = (await context.params).brandId;
    if (input.action === 'memory') return NextResponse.json(await saveBrandMemory(deps(), actor, id, input.memory));
    if (input.action === 'offer') return NextResponse.json(await saveBrandOffer(deps(), actor, id, input.offer));
    return NextResponse.json(await archiveBrandOffer(deps(), actor, id, input.id));
  } catch (e) { return fail(e); }
}
