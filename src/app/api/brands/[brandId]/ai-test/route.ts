import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireCapability } from '@/lib/api-auth';
import { getBrandRegistry } from '@/lib/brands/server';
import { runBrandReply } from '@/lib/brands/brand-ai';
import { rateLimit } from '@/lib/rate-limiter';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const schema = z.object({ message: z.string().trim().min(1).max(1000), history: z.array(z.object({ from: z.enum(['client', 'brand']), text: z.string().trim().min(1).max(1000) })).max(10).optional() });
export async function POST(request: Request, context: { params: Promise<{ brandId: string }> }) {
  const actor = await requireCapability(request, 'brands.manage');
  if (actor instanceof NextResponse) return actor;
  if (actor.role !== 'admin') return NextResponse.json({ error: 'للمدير فقط' }, { status: 403 });
  const limited = rateLimit('brand-ai-test:' + actor.uid, { maxRequests: 20, windowMs: 60_000 });
  if (limited) return limited;
  const input = schema.safeParse(await request.json().catch(() => null));
  if (!input.success) return NextResponse.json({ error: 'اكتب رسالة من 1 لـ1000 حرف، وبحد أقصى 10 رسائل سابقة' }, { status: 400 });
  const id = (await context.params).brandId;
  const brand = (await getBrandRegistry()).find(b => b.id === id);
  if (!brand) return NextResponse.json({ error: 'البراند غير موجود' }, { status: 404 });
  return NextResponse.json(await runBrandReply({ brandId: id, brand, clientMessage: input.data.message, conversationHistory: input.data.history?.map(h => `${h.from === 'client' ? 'العميل' : brand.label}: ${h.text}`).join('\n'), fresh: true }));
}
