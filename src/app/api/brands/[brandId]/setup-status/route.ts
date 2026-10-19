import { NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { getBrandRegistry } from '@/lib/brands/server';
import { brandTracksStock } from '@/lib/brands/registry';
import { brandRole, readBrandScope } from '@/lib/brands/brand-roles';
import { hasBuiltInBrain, liveOffers, memoryIsFilled } from '@/lib/brands/knowledge';
import { loadBrandKnowledge } from '@/lib/brands/knowledge-store';
import { normalizeStageFollowUp } from '@/lib/whatsapp/stage-follow-up';
import { CAMPAIGNS_COLLECTION } from '@/lib/gateway/campaign-store';

export async function GET(request: Request, context: { params: Promise<{ brandId: string }> }) {
  const actor = await requireCapability(request, 'brands.manage');
  if (actor instanceof NextResponse) return actor;
  if (actor.role !== 'admin') return NextResponse.json({ error: 'للمدير فقط' }, { status: 403 });
  try {
    const { brandId: id } = await context.params;
    const brand = (await getBrandRegistry()).find(b => b.id === id);
    if (!brand) return NextResponse.json({ error: 'البراند غير موجود' }, { status: 404 });
    const db = getAdminDb();
    const tracks = brandTracksStock(brand);
    // Filter active moderators in memory to keep every query on a single field.
    const [sessions, users, items, stock, knowledge, doc, campaigns] = await Promise.all([
      db.collection('gateway_sessions').where('brandId', '==', id).get(),
      db.collection('users').where('role', '==', 'moderator').get(),
      db.collection('brand_catalog').doc(id).collection('items').where('active', '==', true).count().get(),
      tracks ? db.collection('inventory').where('brandId', '==', id).count().get() : Promise.resolve(null),
      loadBrandKnowledge(db, id), db.collection('gateway_brands').doc(id).get(),
      db.collection(CAMPAIGNS_COLLECTION).where('brandId', '==', id).count().get(),
    ]);
    const gateway = sessions.docs.map(d => ({ id: d.id, label: String(d.data().label || d.id), status: String(d.data().status || '') }));
    const messenger = brand.channels.filter(c => c.type === 'messenger').length;
    let primary = 0, assistant = 0, allBrands = 0;
    for (const user of users.docs) {
      if (user.data().isActive !== true) continue;
      const scope = readBrandScope(user.data());
      if (!scope.allowedBrands.length) allBrands++;
      const role = brandRole(scope, id);
      if (role === 'primary') primary++;
      if (role === 'assistant') assistant++;
    }
    const builtIn = hasBuiltInBrain(id);
    const mode = !brand.aiEnabled ? 'off' : brand.autoSendEnabled ? 'auto_night' : 'suggest';
    const memoryFilled = memoryIsFilled(knowledge.memory);
    const live = liveOffers(knowledge.offers, Date.now()).length;
    const enabled = normalizeStageFollowUp(doc.data()?.followUp).enabled;
    const stockDocs = stock?.data().count ?? 0;
    const count = campaigns.data().count;
    return NextResponse.json({
      basics: { ok: !!brand.label.trim(), label: brand.label, kind: brand.kind },
      channels: { ok: gateway.length + messenger + brand.channels.filter(c => c.type === 'official').length > 0, gateway, messenger },
      team: { ok: primary + assistant > 0, primary, assistant, allBrands },
      catalog: { ok: items.data().count > 0, items: items.data().count },
      inventory: { tracks, ok: !tracks || stockDocs > 0, stockDocs },
      ai: { ok: builtIn || (mode !== 'off' && memoryFilled), builtIn, mode, memoryFilled },
      followUp: { ok: enabled, enabled }, offers: { ok: live > 0, live }, campaigns: { ok: count > 0, count },
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch { return NextResponse.json({ error: 'تعذر تحميل حالة إعداد البراند' }, { status: 503 }); }
}
