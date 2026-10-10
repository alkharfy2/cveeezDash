import { can } from '@/lib/access/capabilities';
import { createUnifiedItem, updateUnifiedItem, archiveUnifiedItem, UnifiedCatalogError } from '../../catalog/unified-catalog';
import { listMediaLibrary } from '../../media-library';
import { getAdminDb } from '@/lib/firebase-admin';
import type { Operator } from '@/lib/api-auth';
import { catalogItemSchema, type CatalogItem } from '../catalog';
import { getBrandRegistry } from '../../brands/server';
import { ApiError, serialize, validId } from './common';
import { brandAccess } from './brand-common';
const CATALOG_IMAGES_PER_ITEM = 12;
export async function listCatalog(brand: string, op: Operator, all = false) {
  await brandAccess(brand, op);
  const collection = getAdminDb().collection('brand_catalog').doc(brand).collection('items');
  let snap = await collection.limit(500).get();
  const docs = [...snap.docs];
  while (snap.size === 500) {
    snap = await collection.startAfter(snap.docs[snap.size - 1]).limit(500).get();
    docs.push(...snap.docs);
  }
  const items = docs.map(d => ({ id: d.id, ...serialize(d.data()) } as CatalogItem)).filter(i => all && can(op.access ?? op, 'catalog.manage') || i.active && !i.archivedAt).sort((a,b) => a.sortOrder - b.sortOrder);
  return Promise.all(items.map(async item => {
    // Bounded: the list shows thumbnails and an order snapshots the first image; the folder doc has the real count.
    const media = item.archivedAt ? [] : await listMediaLibrary(brand, item.id, { limit: CATALOG_IMAGES_PER_ITEM });
    const images = media.filter(m => m.mimeType?.startsWith('image/')).map(m => m.r2Url);
    // Once legacy URLs have been migrated, archiving the last photo must not revive
    // it through the compatibility array. Historical orders keep their own snapshots.
    const effectiveImages = images.length ? images : item.mediaMigratedAt ? [] : item.images;
    const folder = (await getAdminDb().collection('gateway_media_folders').doc(item.id).get()).data();
    return { ...item, images: effectiveImages, coverUrl: folder?.coverUrl || (images.length ? images[images.length - 1] : effectiveImages[0]) || null, itemCount: folder?.itemCount ?? media.length };
  }));
}
export async function saveCatalogItem(brand: string, id: string | undefined, raw: unknown, op: Operator) {
  await brandAccess(brand, op, 'catalog.manage');
  const data = catalogItemSchema.parse(raw);
  if (data.kind !== (await getBrandRegistry()).find(b => b.id === brand)!.kind) throw new ApiError('نوع الصنف لا يطابق البراند');
  try {
    if (!id) return await createUnifiedItem(brand, { ...data, images: [] }, op);
    const { images: _legacyImages, ...patch } = data;
    await updateUnifiedItem(brand, validId(id), patch, op);
    return { id };
  } catch (e) { throw e instanceof ApiError ? e : new ApiError((e as Error).message, e instanceof UnifiedCatalogError ? e.status : 400); }
}
export async function archiveCatalogItem(brand: string, id: string, op: Operator) {
  await brandAccess(brand, op, 'catalog.manage');
  try { await archiveUnifiedItem(brand, validId(id), op); }
  catch (e) { throw new ApiError((e as Error).message, e instanceof UnifiedCatalogError ? e.status : 400); }
  return { ok: true };
}
