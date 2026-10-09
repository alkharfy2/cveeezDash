import { can } from '@/lib/access/capabilities';
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import type { Operator } from '@/lib/api-auth';
import { catalogItemSchema, type CatalogItem } from '../catalog';
import { getBrandRegistry } from '../../brands/server';
import { ApiError, serialize, validId } from './common';
import { brandAccess } from './brand-common';
export async function listCatalog(brand: string, op: Operator, all = false) {
  await brandAccess(brand, op);
  const snap = await getAdminDb().collection('brand_catalog').doc(brand).collection('items').get();
  return snap.docs.map(d => ({ id: d.id, ...serialize(d.data()) } as CatalogItem)).filter(i => all && can(op.access ?? op, 'catalog.manage') || i.active && !i.archivedAt).sort((a,b) => a.sortOrder - b.sortOrder);
}
export async function saveCatalogItem(brand: string, id: string | undefined, raw: unknown, op: Operator) {
  await brandAccess(brand, op, 'catalog.manage');
  const data = catalogItemSchema.parse(raw);
  if (data.kind !== (await getBrandRegistry()).find(b => b.id === brand)!.kind) throw new ApiError('نوع الصنف لا يطابق البراند');
  const db = getAdminDb();
  const ref = db.collection('brand_catalog').doc(brand).collection('items').doc(id ? validId(id) : db.collection('brand_catalog').doc().id);
  await db.runTransaction(async tx => {
    const old = await tx.get(ref);
    if (id && !old.exists) throw new ApiError('الصنف غير موجود', 404);
    if (old.data()?.archivedAt) throw new ApiError('الصنف مؤرشف');
    const now = Timestamp.now();
    tx.set(ref, { ...data, updatedAt: now, updatedBy: op.uid, ...(old.exists ? {} : { createdAt: now, createdBy: op.uid }) }, { merge: true });
  });
  return { id: ref.id };
}
export async function archiveCatalogItem(brand: string, id: string, op: Operator) {
  await brandAccess(brand, op, 'catalog.manage');
  const ref = getAdminDb().collection('brand_catalog').doc(brand).collection('items').doc(validId(id));
  await getAdminDb().runTransaction(async tx => {
    const old = await tx.get(ref);
    if (!old.exists) throw new ApiError('الصنف غير موجود', 404);
    if (!old.data()?.archivedAt) tx.update(ref, { active: false, archivedAt: Timestamp.now(), updatedAt: Timestamp.now(), updatedBy: op.uid });
  });
  return { ok: true };
}
