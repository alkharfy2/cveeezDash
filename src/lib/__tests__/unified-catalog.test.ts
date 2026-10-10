import assert from 'node:assert/strict';
import { createUnifiedCatalog, type UnifiedCatalogDependencies, type UnifiedDocument } from '../catalog/unified-catalog';
import { migrateUnifiedCatalog } from '../catalog/migration';
import { catalogItemSchema, validateCatalogSelection, validateDiscountCap } from '../orders/catalog';

function fixture() {
  const docs = new Map<string, Record<string, any>>();
  const batches: number[] = [];
  let ids = 0;
  const at = { toMillis: () => 100 };
  const deps: UnifiedCatalogDependencies = {
    newId: () => `model-${++ids}`, now: () => at,
    kind: async brand => { if (!['shop', 'service'].includes(brand)) throw new Error('براند غير صحيح'); return brand === 'shop' ? 'product' : 'service'; },
    get: async path => docs.get(path),
    transaction: async work => {
      const pending: { path: string; data: Record<string, any> }[] = [];
      const result = await work({ get: async path => docs.get(path), set: (path, data) => { pending.push({ path, data }); } });
      for (const { path, data } of pending) docs.set(path, { ...docs.get(path), ...data });
      return result;
    },
    page: async (collection, field, value, after) => [...docs].filter(([path, data]) => path.startsWith(collection + '/') && path.split('/').length === collection.split('/').length + 1 && (!field || data[field] === value))
      .map(([path, data]) => ({ path, id: path.split('/').pop()!, data })).sort((a, b) => a.id.localeCompare(b.id)).filter(d => !after || d.id.localeCompare(after) > 0).slice(0, 500),
    write: async rows => {
      assert.ok(rows.length <= 400);
      batches.push(rows.length);
      for (const row of rows) docs.set(row.path, { ...docs.get(row.path), ...row.data });
    },
  };
  return { deps, docs, batches, catalog: createUnifiedCatalog(deps) };
}
const op = { uid: 'owner', role: 'admin' };
async function main() {
  const f = fixture();
  const { id } = await f.catalog.createUnifiedItem('shop', { name: 'قميص', price: 100, maxDiscount: 10 }, op);
  assert.equal(f.docs.get(`brand_catalog/shop/items/${id}`)?.price, 100);
  assert.equal(f.docs.get(`gateway_media_folders/${id}`)?.name, 'قميص');
  const unpriced = await f.catalog.createUnifiedItem('service', { name: 'فولدر' }, op);
  assert.equal(f.docs.get(`brand_catalog/service/items/${unpriced.id}`)?.price, 0);
  assert.equal(f.docs.get(`brand_catalog/service/items/${unpriced.id}`)?.kind, 'service');
  await f.catalog.updateUnifiedItem('shop', id, { name: 'الاسم الجديد', price: 120 }, op);
  assert.equal(f.docs.get(`gateway_media_folders/${id}`)?.name, 'الاسم الجديد');
  assert.equal(f.docs.get(`brand_catalog/shop/items/${id}`)?.price, 120);
  await assert.rejects(() => f.catalog.updateUnifiedItem('shop', id, { kind: 'service' }, op), /نوع الصنف/);
  assert.equal(f.docs.get(`gateway_media_folders/${id}`)?.name, 'الاسم الجديد');
  const global = await f.catalog.createUnifiedItem('global', { name: 'عام' }, op);
  assert.ok(f.docs.has(`gateway_media_folders/${global.id}`));
  assert.ok(!f.docs.has(`brand_catalog/global/items/${global.id}`));

  f.docs.set('media_library/new', { brandScope: 'shop', uploadedBy: 'owner', r2Url: 'new.jpg', createdAt: { toMillis: () => 20 } });
  f.docs.set('media_library/old', { brandScope: 'shop', uploadedBy: 'owner', r2Url: 'old.jpg', createdAt: { toMillis: () => 10 } });
  f.docs.set('media_library/archived', { folderId: id, r2Url: 'archived.jpg', archivedAt: 'yesterday', createdAt: { toMillis: () => 1 } });
  await f.catalog.assignLooseMediaToFolder('new', id, op);
  await f.catalog.assignLooseMediaToFolder('old', id, op);
  assert.equal(f.docs.get(`gateway_media_folders/${id}`)?.itemCount, 2);
  assert.equal(f.docs.get(`gateway_media_folders/${id}`)?.coverUrl, 'old.jpg');
  await f.catalog.assignLooseMediaToFolder('old', id, op); // retry is idempotent
  assert.equal(f.docs.get(`gateway_media_folders/${id}`)?.itemCount, 2);
  f.docs.set('media_library/foreign', { brandScope: 'service', uploadedBy: 'other', r2Url: 'foreign.jpg' });
  await assert.rejects(() => f.catalog.assignLooseMediaToFolder('foreign', id, { uid: 'owner', role: 'moderator' }), /صور الآخرين/);
  await assert.rejects(() => f.catalog.assignLooseMediaToFolder('foreign', id, op), /نفس البراند/);
  assert.equal(f.docs.get('media_library/foreign')?.folderId, undefined);

  for (let i = 0; i < 1201; i++) f.docs.set(`media_library/photo-${String(i).padStart(4, '0')}`, { folderId: id, r2Url: `${i}.jpg` });
  await f.catalog.refreshFolderMeta(id);
  assert.equal(f.docs.get(`gateway_media_folders/${id}`)?.itemCount, 1203);
  assert.equal(await f.catalog.archiveUnifiedItem('shop', id, op), 1203);
  for (const path of [`brand_catalog/shop/items/${id}`, `gateway_media_folders/${id}`, 'media_library/new', 'media_library/photo-1200']) assert.ok(f.docs.get(path)?.archivedAt);
  assert.ok(f.batches.length > 3);
  assert.equal(f.docs.get(`gateway_media_folders/${id}`)?.active, false);
  assert.equal(f.docs.get(`gateway_media_folders/${id}`)?.itemCount, 0);
  assert.equal(f.docs.get(`gateway_media_folders/${id}`)?.archivedBy, 'owner');
  assert.equal(f.docs.get('media_library/new')?.r2Url, 'new.jpg'); // historical access remains
  assert.equal(await f.catalog.archiveUnifiedItem('shop', id, op), 0);
  await assert.rejects(() => f.catalog.updateUnifiedItem('shop', id, { name: 'revive' }, op), /مؤرشف/);
  await assert.rejects(() => f.catalog.assignLooseMediaToFolder('foreign', id, op), /غير متاح/);

  const model = { id: 'x', ...catalogItemSchema.parse({ name: 'صنف', kind: 'product', price: 100, maxDiscount: 10 }) };
  const selected = { catalogItemId: 'x', qty: 2, unitPrice: 100 };
  assert.throws(() => validateCatalogSelection([{ ...selected, unitPrice: 0 }], [{ ...model, price: 0, maxDiscount: 0 }], 0), /الصنف غير متاح/);
  validateCatalogSelection([selected], [model], 20);
  assert.equal(validateDiscountCap([selected], [model], 20), 20);
  assert.throws(() => validateDiscountCap([selected], [model], 20.01), /الخصم/);

  const m = fixture();
  const legacy = { name: 'قديم', kind: 'product', price: 50, maxDiscount: 0, images: ['https://example.com/1.jpg', 'https://example.com/1.jpg'], active: true, createdBy: 'owner' };
  m.docs.set('brand_catalog/shop/items/legacy', legacy);
  m.docs.set('gateway_media_folders/orphan', { name: 'فولدر قديم', brandScope: 'service' });
  m.docs.set('gateway_media_folders/archived-orphan', { name: 'مؤرشف', brandScope: 'shop', archivedAt: 'past', archivedBy: 'owner' });
  m.docs.set('media_library/orphan-photo', { folderId: 'archived-orphan', r2Url: 'keep.jpg' });
  async function* pages(): AsyncGenerator<UnifiedDocument[]> { yield [...m.docs].filter(([path]) => path.startsWith('brand_catalog/')).map(([path, data]) => ({ id: path.split('/').pop()!, path, data })); }
  const before = JSON.stringify([...m.docs]);
  const dry = await migrateUnifiedCatalog(m.deps, pages());
  assert.equal(JSON.stringify([...m.docs]), before);
  assert.equal(dry.foldersCreated, 1); assert.equal(dry.itemsCreated, 2); assert.equal(dry.imagesMigrated, 1);
  await migrateUnifiedCatalog(m.deps, pages(), true);
  assert.equal(m.docs.get('brand_catalog/service/items/orphan')?.price, 0);
  assert.equal(m.docs.get('brand_catalog/service/items/orphan')?.kind, 'service');
  assert.ok(m.docs.get('brand_catalog/shop/items/archived-orphan')?.archivedAt);
  assert.ok(m.docs.get('media_library/orphan-photo')?.archivedAt);
  assert.equal(m.docs.get('gateway_media_folders/legacy')?.itemCount, 1);
  const count = m.docs.size;
  const second = await migrateUnifiedCatalog(m.deps, pages(), true);
  assert.equal(m.docs.size, count);
  assert.equal(second.imagesMigrated + second.foldersCreated + second.itemsCreated, 0);
  assert.ok(m.docs.get('brand_catalog/shop/items/legacy')?.mediaMigratedAt);
  m.docs.set('gateway_media_folders/legacy', { brandScope: 'service', name: 'تعارض' });
  const conflict = await migrateUnifiedCatalog(m.deps, pages(), true);
  assert.equal(conflict.conflicts, 1);
  assert.equal(m.docs.get('gateway_media_folders/legacy')?.name, 'تعارض');
  const collisions = fixture();
  async function* duplicateIds(): AsyncGenerator<UnifiedDocument[]> { yield ['shop', 'service'].map(brand => ({ id: 'same', path: `brand_catalog/${brand}/items/same`, data: { ...legacy, images: [] } })); }
  const audit = await migrateUnifiedCatalog(collisions.deps, duplicateIds());
  assert.equal(audit.conflicts, 1);
  assert.equal(audit.foldersCreated, 1);
  assert.equal(collisions.docs.size, 0);
  console.log('✓ unified creation, rename, paged archival, media ownership, unpriced selection, discount caps and idempotent dry-run migration');
}
void main().catch(e => { console.error(e); process.exitCode = 1; });
