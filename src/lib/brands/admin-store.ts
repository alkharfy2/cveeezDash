import type { Firestore } from 'firebase-admin/firestore';
import { normalizeBrand, FALLBACK_BRANDS } from './registry';
import { brandIdSchema, planBrandMutation } from './mutations';
import { CHANNELS } from '../channel-config';
import { invalidateBrandRegistry } from './server';
export async function mutateBrand(db: Firestore, actor: { uid: string; role: string; name: string }, input: { id: string; action: string; data?: unknown; reason?: string }) {
  if (actor.role !== 'admin') throw new Error('للمدير فقط');
  const id = brandIdSchema.parse(input.id);
  const ref = db.collection('gateway_brands').doc(id);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const old = snap.exists ? normalizeBrand(id, snap.data()) : FALLBACK_BRANDS.find(b => b.id === id);
    const at = new Date().toISOString();
    const patch = planBrandMutation(actor.role, input.action, old, input.data, input.reason || '', at);
    // The settings page promises this: items of the old kind would no longer pass catalog validation.
    if ('kind' in patch && patch.kind && old && patch.kind !== old.kind) {
      const items = await tx.get(db.collection('brand_catalog').doc(id).collection('items').where('kind', '==', old.kind).limit(50));
      if (items.docs.some(d => !d.data().archivedAt)) throw new Error('الكتالوج فيه أصناف من النوع الحالي — أرشفها الأول قبل تغيير النوع');
    }
    const beforeChannels = old?.channels || [];
    const afterChannels = 'channels' in patch ? patch.channels ?? beforeChannels : beforeChannels;
    const bindings: { ref: FirebaseFirestore.DocumentReference; brandId: string }[] = [];
    const pagesRef = db.collection('messenger_meta').doc('pages');
    const pageSnap = await tx.get(pagesRef);
    const pageData = pageSnap.data() || {};
    const extra = (pageData.extra || []) as { pageId: string; brandId: string; name?: string }[];
    const primaryId = (process.env.MESSENGER_PAGE_ID || '').trim();
    const affected = [...new Map([...beforeChannels, ...afterChannels].map(c => [c.type + ':' + c.id, c])).values()];
    for (const c of affected) {
      const selected = afterChannels.some(n => n.type === c.type && n.id === c.id);
      if (c.type === 'official') {
        if (selected && (!['cveeez','promptmaster'].includes(c.id) || !CHANNELS[c.id as 'cveeez'].id || old?.officialChannel !== c.id)) throw new Error('الخط الرسمي للقراءة فقط');
        if (!selected) throw new Error('الخط الرسمي للقراءة فقط');
      } else if (c.type === 'gateway') {
        const sessionRef = db.collection('gateway_sessions').doc(c.id);
        const session = await tx.get(sessionRef);
        if (!session.exists) throw new Error('الجلسة غير موجودة');
        if (selected || session.data()?.brandId === id) bindings.push({ ref: sessionRef, brandId: selected ? id : '' });
      } else {
        if (c.id === primaryId) { if (id !== 'cveeez' || !selected) throw new Error('الصفحة الأساسية مرتبطة بسيفيز'); continue; }
        const page = extra.find(p => p.pageId === c.id);
        if (!page) throw new Error('الصفحة غير موجودة');
        if (selected || page.brandId === id) page.brandId = selected ? id : '';
      }
    }
    // Read other owners before writing: one channel belongs to one brand.
    const registry = await tx.get(db.collection('gateway_brands'));
    for (const owner of registry.docs) {
      if (owner.id === id) continue;
      const data = normalizeBrand(owner.id, owner.data());
      const channels = data.channels.filter(c => !afterChannels.some(n => n.type === c.type && n.id === c.id));
      if (channels.length !== data.channels.length) {
        tx.set(owner.ref, { channels, updatedAt: at, updatedBy: actor.uid }, { merge: true });
        tx.create(db.collection('audit_log').doc(), { action: 'brands.channel.rebind', actorUid: actor.uid, actorName: actor.name, targetCollection: 'gateway_brands', targetId: owner.id, before: { channels: data.channels }, after: { channels }, reason: 'rebound to ' + id, at });
      }
    }
    for (const b of bindings) tx.update(b.ref, { brandId: b.brandId });
    if (affected.some(c => c.type === 'messenger')) tx.set(pagesRef, { extra }, { merge: true });
    // A seed brand edited for the first time keeps its seed (label, channels…) under a partial patch.
    tx.set(ref, { ...(snap.exists ? {} : old ?? normalizeBrand(id)), ...patch, updatedAt: at, updatedBy: actor.uid, ...(old ? {} : { createdAt: at, createdBy: actor.uid }) }, { merge: true });
    tx.create(db.collection('audit_log').doc(), { action: 'brands.' + input.action, actorUid: actor.uid, actorName: actor.name, targetCollection: 'gateway_brands', targetId: id, before: old || null, after: patch, reason: input.reason || null, at });
  });
  invalidateBrandRegistry();
  const { invalidateMessengerPages } = await import('../messenger/pages');
  invalidateMessengerPages();
  return { ok: true, id };
}
