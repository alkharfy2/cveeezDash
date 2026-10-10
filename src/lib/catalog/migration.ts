import { createHash } from 'node:crypto';
import { catalogItemSchema } from '../orders/catalog';
import { createUnifiedCatalog, type UnifiedCatalogDependencies, type UnifiedDocument } from './unified-catalog';

export async function migrateUnifiedCatalog(deps: UnifiedCatalogDependencies, catalogPages: AsyncIterable<UnifiedDocument[]>, apply = false) {
  const counts = { processed: 0, foldersCreated: 0, itemsCreated: 0, imagesMigrated: 0, skipped: 0, conflicts: 0 };
  const catalog = createUnifiedCatalog(deps);
  const identities = new Map<string, string>();
  for await (const page of catalogPages) for (const doc of page) {
    const parts = doc.path.split('/');
    if (parts.length !== 4 || parts[0] !== 'brand_catalog' || parts[2] !== 'items') continue;
    const brand = parts[1];
    const folderPath = `gateway_media_folders/${doc.id}`;
    counts.processed++;
    const folder = await deps.get(folderPath);
    if (folder && folder.brandScope !== brand || identities.has(doc.id) && identities.get(doc.id) !== brand) { counts.conflicts++; continue; }
    identities.set(doc.id, brand);
    const at = doc.data.createdAt || deps.now();
    const archive = doc.data.archivedAt || folder?.archivedAt;
    if (!folder) {
      counts.foldersCreated++;
      if (apply) await deps.transaction(async tx => {
        if (!await tx.get(folderPath)) tx.set(folderPath, {
          name: doc.data.name, brandScope: brand, createdAt: at, createdBy: doc.data.createdBy || 'catalog-migration',
          active: doc.data.active !== false && !archive, coverUrl: null, itemCount: 0,
          ...(archive ? { archivedAt: archive, archivedBy: doc.data.archivedBy || 'catalog-migration' } : {}),
        });
      });
    } else counts.skipped++;
    const urls = new Set<string>();
    let after: string | undefined;
    do {
      const media = await deps.page('media_library', 'folderId', doc.id, after);
      for (const image of media) urls.add(image.data.r2Url);
      after = media.length === 500 ? media[media.length - 1].id : undefined;
    } while (after);
    for (const url of Array.isArray(doc.data.images) ? doc.data.images : []) {
      if (typeof url !== 'string' || !url || urls.has(url)) { counts.skipped++; continue; }
      urls.add(url);
      counts.imagesMigrated++;
      if (apply) {
        const id = createHash('sha256').update(`${brand}\n${doc.id}\n${url}`).digest('hex');
        await deps.transaction(async tx => {
          const path = `media_library/legacy-${id}`;
          if (!await tx.get(path)) tx.set(path, {
            r2Url: url, r2Key: '', name: doc.data.name + ' - صورة', tags: [], mimeType: /\.png(?:\?|$)/i.test(url) ? 'image/png' : /\.webp(?:\?|$)/i.test(url) ? 'image/webp' : 'image/jpeg', sizeBytes: 0,
            brandScope: brand, folderId: doc.id, createdAt: at, uploadedBy: doc.data.createdBy || 'catalog-migration', uploadedByName: 'ترحيل الكتالوج',
            ...(archive ? { archivedAt: archive, archivedBy: doc.data.archivedBy || 'catalog-migration' } : {}),
          });
        });
      }
    }
    if (apply) {
      // Catalog name wins for a previously divergent pair; no commerce fields are discarded.
      await deps.write([
        { path: folderPath, data: { name: doc.data.name, active: doc.data.active !== false && !archive } },
        { path: doc.path, data: { mediaMigratedAt: doc.data.mediaMigratedAt || deps.now() } },
      ]);
      if (archive) await catalog.archiveUnifiedItem(brand, doc.id, { uid: doc.data.archivedBy || folder?.archivedBy || 'catalog-migration' });
      await catalog.refreshFolderMeta(doc.id);
    }
  }
  let after: string | undefined;
  do {
    const folders = await deps.page('gateway_media_folders', undefined, undefined, after);
    for (const folder of folders) {
      const brand = folder.data.brandScope || 'global';
      if (brand === 'global') { counts.skipped++; continue; }
      const path = `brand_catalog/${brand}/items/${folder.id}`;
      if (await deps.get(path)) { counts.skipped++; continue; }
      let kind: 'product' | 'service';
      try { kind = await deps.kind(brand); } catch { counts.conflicts++; continue; }
      counts.processed++; counts.itemsCreated++;
      if (apply) {
        await deps.transaction(async tx => {
          const [item, currentFolder] = await Promise.all([tx.get(path), tx.get(folder.path)]);
          if (!item && currentFolder) tx.set(path, {
            ...catalogItemSchema.parse({ name: String(currentFolder.name ?? '').trim() || 'صنف بدون اسم', kind, price: 0, maxDiscount: 0, active: currentFolder.active !== false && !currentFolder.archivedAt }),
            createdAt: currentFolder.createdAt || deps.now(), createdBy: currentFolder.createdBy || 'catalog-migration',
            ...(currentFolder.archivedAt ? { archivedAt: currentFolder.archivedAt, archivedBy: currentFolder.archivedBy || 'catalog-migration' } : {}),
          });
        });
        if (folder.data.archivedAt) await catalog.archiveUnifiedItem(brand, folder.id, { uid: folder.data.archivedBy || 'catalog-migration' });
        await catalog.refreshFolderMeta(folder.id);
      }
    }
    after = folders.length === 500 ? folders[folders.length - 1].id : undefined;
  } while (after);
  return counts;
}
