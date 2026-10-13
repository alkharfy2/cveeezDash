import { catalogItemSchema, type CatalogItem } from '../orders/catalog';
import type { Operator } from '../api-auth';

type Data = Record<string, any>;
export type UnifiedDocument = { id: string; path: string; data: Data };
export interface UnifiedTransaction {
  get(path: string): Promise<Data | undefined>;
  set(path: string, data: Data): void;
}
/** All list implementations must page by document ID, with at most 500 records per read. */
export interface UnifiedCatalogDependencies {
  newId(): string;
  now(): unknown;
  kind(brand: string): Promise<'product' | 'service'>;
  get(path: string): Promise<Data | undefined>;
  transaction<T>(work: (tx: UnifiedTransaction) => Promise<T>): Promise<T>;
  page(collection: string, field?: string, value?: string, after?: string): Promise<UnifiedDocument[]>;
  write(documents: { path: string; data: Data }[]): Promise<void>;
}
export type UnifiedInput = { name: string; kind?: 'product' | 'service'; price?: number; maxDiscount?: number; unit?: string; info?: Record<string, string>; variants?: Record<string, string[]>; variantImages?: Record<string, Record<string, string>>; active?: boolean; sortOrder?: number; images?: string[] };
export class UnifiedCatalogError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
const itemPath = (brand: string, id: string) => `brand_catalog/${brand}/items/${id}`;
const folderPath = (id: string) => `gateway_media_folders/${id}`;
function identity(brand: string, id?: string) {
  if (!brand || brand.includes('/') || id !== undefined && (!id || id.includes('/'))) throw new Error('معرف غير صحيح');
}
function folderData(brand: string, name: string, op: Pick<Operator, 'uid'>, at: unknown) {
  return { name, brandScope: brand, coverUrl: null, itemCount: 0, active: true, createdAt: at, createdBy: op.uid };
}

// Authorization remains at the existing entry points: commerce capability, operator folder
// creation, media.manage folder archival, and admin/uploader image changes respectively.
export function createUnifiedCatalog(deps: UnifiedCatalogDependencies) {
  async function createUnifiedItem(brand: string, input: UnifiedInput, op: Pick<Operator, 'uid'>) {
    identity(brand);
    const kind = brand === 'global' ? 'service' : await deps.kind(brand);
    if (input.kind && input.kind !== kind) throw new Error('نوع الصنف لا يطابق البراند');
    const data = catalogItemSchema.parse({ kind, price: 0, maxDiscount: 0, ...input, images: [] });
    const id = deps.newId();
    const at = deps.now();
    await deps.transaction(async tx => {
      tx.set(folderPath(id), { ...folderData(brand, data.name, op, at), active: data.active });
      if (brand !== 'global') tx.set(itemPath(brand, id), { ...data, createdAt: at, createdBy: op.uid, updatedAt: at, updatedBy: op.uid });
    });
    return { id };
  }

  /** Gives an existing photo folder (no commerce data yet) its item document under the same id. */
  async function adoptFolder(brand: string, id: string, input: UnifiedInput, op: Pick<Operator, 'uid'>) {
    identity(brand, id);
    const kind = await deps.kind(brand);
    if (input.kind && input.kind !== kind) throw new Error('نوع الصنف لا يطابق البراند');
    const data = catalogItemSchema.parse({ kind, price: 0, maxDiscount: 0, ...input, images: [] });
    await deps.transaction(async tx => {
      const [item, folder] = await Promise.all([tx.get(itemPath(brand, id)), tx.get(folderPath(id))]);
      if (item) throw new UnifiedCatalogError('الصنف موجود بالفعل، أعد تحميل الصفحة', 409);
      if (!folder || folder.archivedAt) throw new UnifiedCatalogError('الفولدر غير موجود', 404);
      if (folder.brandScope !== brand) throw new Error('الفولدر تابع لبراند آخر');
      const at = deps.now();
      tx.set(itemPath(brand, id), { ...data, createdAt: at, createdBy: op.uid, updatedAt: at, updatedBy: op.uid });
      tx.set(folderPath(id), { name: data.name, active: data.active, updatedAt: at, updatedBy: op.uid });
    });
    return { id };
  }

  async function updateUnifiedItem(brand: string, id: string, patch: Partial<CatalogItem>, op: Pick<Operator, 'uid'>) {
    identity(brand, id);
    const kind = await deps.kind(brand);
    await deps.transaction(async tx => {
      const [old, folder] = await Promise.all([tx.get(itemPath(brand, id)), tx.get(folderPath(id))]);
      if (!old) throw new UnifiedCatalogError('الصنف غير موجود', 404);
      if (old.archivedAt || folder?.archivedAt) throw new Error('الصنف مؤرشف');
      if (folder && folder.brandScope !== brand) throw new Error('الفولدر تابع لبراند آخر');
      const data = catalogItemSchema.parse({ ...old, ...patch, images: old.images || [] });
      if (data.kind !== kind) throw new Error('نوع الصنف لا يطابق البراند');
      const at = deps.now();
      tx.set(itemPath(brand, id), { ...data, updatedAt: at, updatedBy: op.uid });
      tx.set(folderPath(id), { ...(folder ? {} : folderData(brand, data.name, op, old.createdAt || at)), name: data.name, active: data.active, updatedAt: at, updatedBy: op.uid });
    });
  }

  async function refreshFolderMeta(id: string) {
    await deps.transaction(async tx => {
      // Every child mutation touches the folder, so a concurrent upload/archive/move
      // retries this metadata scan rather than committing a stale cover or count.
      const folder = await tx.get(folderPath(id));
      if (!folder) return;
      let after: string | undefined;
      let count = 0, pages = 0;
      let cover: { url: string; at: number; id: string } | undefined;
      do {
        const docs = await deps.page('media_library', 'folderId', id, after);
        for (const doc of docs) if (!doc.data.archivedAt) {
          count++;
          const at = doc.data.createdAt?.toMillis?.() ?? 0;
          if (!cover || at < cover.at || at === cover.at && doc.id < cover.id) cover = { url: doc.data.r2Url, at, id: doc.id };
        }
        after = docs.length === 500 ? docs[docs.length - 1].id : undefined;
        pages++;
      } while (after && pages < 20);
      tx.set(folderPath(id), { coverUrl: folder.archivedAt ? null : cover?.url || null, itemCount: folder.archivedAt ? 0 : count });
    });
  }

  async function archiveUnifiedItem(brand: string, id: string, op: Pick<Operator, 'uid'>) {
    identity(brand, id);
    const kind = brand === 'global' ? 'service' : await deps.kind(brand);
    const at = deps.now();
    await deps.transaction(async tx => {
      const [old, folder] = await Promise.all([brand === 'global' ? undefined : tx.get(itemPath(brand, id)), tx.get(folderPath(id))]);
      if (!old && !folder) throw new UnifiedCatalogError('الصنف غير موجود', 404);
      if (folder && folder.brandScope !== brand) throw new Error('الفولدر تابع لبراند آخر');
      const archive = { active: false, archivedAt: old?.archivedAt || folder?.archivedAt || at, archivedBy: old?.archivedBy || folder?.archivedBy || op.uid, updatedAt: at, updatedBy: op.uid };
      const name = old?.name || folder?.name;
      if (brand !== 'global') tx.set(itemPath(brand, id), { ...(old ? {} : { ...catalogItemSchema.parse({ name, kind, price: 0, maxDiscount: 0 }), createdAt: folder?.createdAt || at, createdBy: folder?.createdBy || op.uid }), ...archive });
      tx.set(folderPath(id), { ...(folder ? {} : folderData(brand, name, op, old?.createdAt || at)), ...archive, coverUrl: null, itemCount: 0 });
    });
    // Identity is archived first; retrying also finishes any interrupted child sweep.
    let after: string | undefined;
    let archived = 0;
    do {
      const docs = await deps.page('media_library', 'folderId', id, after);
      const live = docs.filter(d => !d.data.archivedAt);
      for (let i = 0; i < live.length; i += 400) await deps.write(live.slice(i, i + 400).map(d => ({ path: d.path, data: { archivedAt: at, archivedBy: op.uid } })));
      archived += live.length;
      after = docs.length === 500 ? docs[docs.length - 1].id : undefined;
    } while (after);
    return archived;
  }

  async function assignLooseMediaToFolder(mediaId: string, folderId: string, op: Pick<Operator, 'uid' | 'role'>) {
    identity('media', mediaId); identity('folder', folderId);
    await deps.transaction(async tx => {
      const [media, folder] = await Promise.all([tx.get(`media_library/${mediaId}`), tx.get(folderPath(folderId))]);
      if (!media || media.archivedAt || !folder || folder.archivedAt || folder.active === false) throw new Error('الصورة أو الفولدر غير متاح');
      if (op.role !== 'admin' && media.uploadedBy !== op.uid) throw new UnifiedCatalogError('لا يمكنك نقل صور الآخرين', 403);
      if ((media.brandScope || 'global') !== folder.brandScope) throw new Error('الصورة والفولدر لازم يكونوا لنفس البراند');
      if (media.folderId && media.folderId !== folderId) throw new Error('الصورة موجودة في فولدر بالفعل');
      tx.set(`media_library/${mediaId}`, { folderId, updatedAt: deps.now(), updatedBy: op.uid });
      tx.set(folderPath(folderId), { updatedAt: deps.now() });
    });
    await refreshFolderMeta(folderId);
  }
  return { createUnifiedItem, adoptFolder, updateUnifiedItem, archiveUnifiedItem, assignLooseMediaToFolder, refreshFolderMeta };
}

async function runtime() {
  const { unifiedCatalogDependencies } = await import('./unified-catalog-db');
  return createUnifiedCatalog(unifiedCatalogDependencies());
}
export async function createUnifiedItem(brand: string, input: UnifiedInput, op: Pick<Operator, 'uid'>) { return (await runtime()).createUnifiedItem(brand, input, op); }
export async function adoptUnifiedFolder(brand: string, id: string, input: UnifiedInput, op: Pick<Operator, 'uid'>) { return (await runtime()).adoptFolder(brand, id, input, op); }
export async function updateUnifiedItem(brand: string, id: string, patch: Partial<CatalogItem>, op: Pick<Operator, 'uid'>) { return (await runtime()).updateUnifiedItem(brand, id, patch, op); }
export async function archiveUnifiedItem(brand: string, id: string, op: Pick<Operator, 'uid'>) { return (await runtime()).archiveUnifiedItem(brand, id, op); }
export async function assignLooseMediaToFolder(mediaId: string, folderId: string, op: Pick<Operator, 'uid' | 'role'>) { return (await runtime()).assignLooseMediaToFolder(mediaId, folderId, op); }
export async function refreshUnifiedFolderMeta(id: string) { return (await runtime()).refreshFolderMeta(id); }
