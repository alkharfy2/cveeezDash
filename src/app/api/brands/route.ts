import { NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { getBrandRegistry } from '@/lib/brands/server';
import { mutateBrand } from '@/lib/brands/admin-store';
import { CHANNELS } from '@/lib/channel-config';
export async function GET(request: Request) {
  const actor = await requireCapability(request, 'brands.manage');
  if (actor instanceof NextResponse) return actor;
  try {
    const db = getAdminDb();
    const [brands, sessions, pages] = await Promise.all([getBrandRegistry(), db.collection('gateway_sessions').get(), db.collection('messenger_meta').doc('pages').get()]);
    const extra = pages.data()?.extra || [];
    const primary = (process.env.MESSENGER_PAGE_ID || '').trim();
    return NextResponse.json({ brands, channels: [
      ...(['cveeez','promptmaster'] as const).map(id => ({ type: 'official', id, label: CHANNELS[id].label })),
      ...sessions.docs.map(d => ({ type: 'gateway', id: d.id, label: d.data().label || d.id, status: d.data().status || '' })),
      ...(primary ? [{ type: 'messenger', id: primary, label: 'Cveeez' }] : []),
      ...extra.map((p: { pageId: string; name?: string }) => ({ type: 'messenger', id: p.pageId, label: p.name || p.pageId }))
    ] }, { headers: { 'Cache-Control': 'no-store' } });
  } catch { return NextResponse.json({ error: 'تعذر تحميل البراندات' }, { status: 503 }); }
}
export async function POST(request: Request) {
  const actor = await requireCapability(request, 'brands.manage');
  if (actor instanceof NextResponse) return actor;
  try { return NextResponse.json(await mutateBrand(getAdminDb(), actor, await request.json())); }
  catch(e) { return NextResponse.json({ error: (e as Error).message }, { status: 400 }); }
}
