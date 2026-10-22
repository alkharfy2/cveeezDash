import { getFirestore, Timestamp, type DocumentData, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';
import { SharedQueryCache } from './server/shared-query-cache';

const COLLECTION = 'media_library';

export interface MediaLibraryItem {
  id: string;
  name: string;
  tags: string[];
  r2Url: string;
  r2Key: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: string;
  uploadedByName: string;
  createdAt: number;
  // Per-brand scoping (gateway): 'global' (official channels, default) or a gateway brand id.
  // Items with no field are treated as 'global' (backward-compatible, no migration needed).
  brandScope?: string;
  // Optional catalog folder (a "model"): items with a folderId belong to that folder; items without
  // one are the loose/flat library. Cover of a folder = its first uploaded item.
  folderId?: string;
}

// NOTE (Phase-5 review #4/#5): the LOOSE views (no folderId) fetch a window then filter in memory,
// so a very large catalog (many folder items sharing this collection) could push a brand's/official's
// LOOSE items out of the window. Windows are raised as a mitigation. The catalog itself is unaffected
// (folderId is an exact equality query below). Proper fix if catalogs reach 10k+: a separate
// gateway_folder_items collection, or backfill folderId:null + a (brandScope,folderId) composite index.
const FOLDER_WINDOW = 5000;
const looseWindow = (scope: string) => (scope === 'global' ? 2000 : 1500);
function viewQuery(scope: string, folderId?: string): Query {
  const col = getFirestore().collection(COLLECTION);
  return folderId ? col.where('folderId', '==', folderId)
    : scope !== 'global' ? col.where('brandScope', '==', scope)
      : col.orderBy('createdAt', 'desc');
}

// One shared listener per scope/folder per process (globalThis: the inbox picker, the AI senders and
// MCP live in different route bundles). Every picker open used to re-read the whole 1,500–2,000-doc
// window (~150K reads/week on the Oct-22 meter); now an open costs nothing while the view is warm and
// uploads/archives/moves still show up immediately. Idle views close after 10 min.
const LIVE_KEY = Symbol.for('cveeez.mediaLibrary.live');
function liveView(scope: string, folderId?: string): SharedQueryCache<DocumentData> {
  const g = globalThis as unknown as Record<symbol, Map<string, SharedQueryCache<DocumentData>> | undefined>;
  const views = g[LIVE_KEY] ??= new Map();
  const key = folderId ? 'folder:' + folderId : 'scope:' + scope;
  let view = views.get(key);
  if (!view) {
    const query = viewQuery(scope, folderId).limit(folderId ? FOLDER_WINDOW : looseWindow(scope));
    view = new SharedQueryCache<DocumentData>({ subscribe: (receive, fail) => query.onSnapshot(snap => {
      receive(snap.docChanges().map(change => ({ id: change.doc.id, type: change.type,
        value: change.type === 'removed' ? undefined : change.doc.data() })));
    }, fail) });
    views.set(key, view);
  }
  return view;
}

/** Bounded paged read — the fallback when the listener fails, and the catalog's small `limit` reads. */
async function directDocs(scope: string, folderId?: string, limit?: number): Promise<QueryDocumentSnapshot[]> {
  const pageSize = folderId ? 1000 : 500;
  const window = limit ?? (folderId ? FOLDER_WINDOW : looseWindow(scope));
  const docs: QueryDocumentSnapshot[] = [];
  let page = await viewQuery(scope, folderId).limit(Math.min(pageSize, window)).get();
  docs.push(...page.docs);
  while (page.size === pageSize && docs.length < window) {
    page = await viewQuery(scope, folderId).startAfter(page.docs[page.size - 1]).limit(pageSize).get();
    docs.push(...page.docs);
  }
  return docs;
}

/**
 * List library items. Without folderId → the LOOSE items of a scope (not in any folder), i.e. the
 * flat library. With folderId → exactly that folder's items. Query-level equality filters (auto
 * single-field index); 'global' loose view keeps the newest-window fallback for legacy no-field items.
 */
export async function listMediaLibrary(scope: string = 'global', folderId?: string, options: { limit?: number } = {}): Promise<MediaLibraryItem[]> {
  if (getApps().length === 0) return [];
  try {
    let docs: Array<{ id: string; data: () => DocumentData }>;
    if (options.limit) docs = await directDocs(scope, folderId, options.limit);
    else {
      try {
        docs = [...(await liveView(scope, folderId).read()).entries()].map(([id, data]) => ({ id, data: () => data }));
      } catch (e) {
        console.warn('[media-library] live view unavailable, direct read', e);
        docs = await directDocs(scope, folderId);
      }
    }
    return docs
      // أرشفة بدل مسح (أكتوبر 2026): المؤرشف بيفضل في R2 (رسايل قديمة بتشاور عليه) بس مابيظهرش.
      .filter((d) => !d.data().archivedAt)
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          name: data.name,
          tags: Array.isArray(data.tags) ? data.tags : [],
          r2Url: data.r2Url,
          r2Key: data.r2Key,
          mimeType: data.mimeType,
          sizeBytes: data.sizeBytes || 0,
          uploadedBy: data.uploadedBy,
          uploadedByName: data.uploadedByName || 'مستخدم',
          createdAt: (data.createdAt as Timestamp | undefined)?.toMillis?.() || 0,
          brandScope: (data.brandScope as string | undefined) || 'global',
          folderId: (data.folderId as string | undefined) || undefined,
        };
      })
      // folderId view: exactly that folder's items. loose view: this scope's items NOT in any folder.
      .filter((it) => (folderId ? it.folderId === folderId : it.brandScope === scope && !it.folderId))
      .sort((a, b) => b.createdAt - a.createdAt); // newest first (the equality queries have no orderBy)
  } catch (err) {
    console.error('[media-library] list failed', err);
    return [];
  }
}

export async function addMediaLibraryItem(input: {
  name: string;
  tags: string[];
  r2Url: string;
  r2Key: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: string;
  uploadedByName: string;
  brandScope?: string; // gateway brand id, or omit/'global' for the shared official library
  folderId?: string; // catalog folder this item belongs to (omit = loose/flat library)
}): Promise<string> {
  // folderId/brandScope are pulled OUT of the spread on purpose. `{ ...input }` copies a key even
  // when its value is undefined, so a caller that passes `folderId` explicitly — as the dashboard
  // upload route does, where it is undefined for a loose (not-in-a-folder) item — left
  // `folderId: undefined` in the document and Firestore rejected the whole write with
  // "Cannot use 'undefined' as a Firestore value (found in field 'folderId')". The conditional
  // spread below could never remove a key the earlier spread had already added.
  const { folderId, brandScope, ...rest } = input;
  const db = getFirestore();
  const ref = db.collection(COLLECTION).doc();
  const data = {
    ...rest,
    brandScope: brandScope || 'global',
    ...(folderId ? { folderId } : {}),
    createdAt: Timestamp.now(),
  };
  await db.runTransaction(async tx => {
    if (folderId) {
      const folder = await tx.get(db.collection('gateway_media_folders').doc(folderId));
      if (!folder.exists || folder.data()?.archivedAt) throw new Error('الفولدر غير متاح');
      data.brandScope = folder.data()!.brandScope || 'global';
      tx.set(folder.ref, { updatedAt: Timestamp.now() }, { merge: true });
    }
    tx.set(ref, data);
  });
  return ref.id;
}

/**
 * Archives (never deletes) a library item — owner rule, Oct 2026. The R2 object stays: messages
 * already sent to customers point at its URL, and deleting it would break their history.
 */
export async function archiveMediaLibraryItem(id: string, archivedBy: string): Promise<MediaLibraryItem | null> {
  const ref = getFirestore().collection(COLLECTION).doc(id);
  const data = await getFirestore().runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const data = snap.data()!;
    const folder = data.folderId ? await tx.get(getFirestore().collection('gateway_media_folders').doc(data.folderId)) : null;
    const now = Timestamp.now();
    tx.update(ref, { archivedAt: now, archivedBy });
    if (folder?.exists) tx.set(folder.ref, { updatedAt: now }, { merge: true });
    return data;
  });
  if (!data) return null;
  return {
    id,
    name: data.name,
    tags: Array.isArray(data.tags) ? data.tags : [],
    r2Url: data.r2Url,
    r2Key: data.r2Key,
    mimeType: data.mimeType,
    sizeBytes: data.sizeBytes || 0,
    uploadedBy: data.uploadedBy,
    uploadedByName: data.uploadedByName || 'مستخدم',
    createdAt: (data.createdAt as Timestamp | undefined)?.toMillis?.() || 0,
  };
}

export async function getMediaLibraryItem(id: string): Promise<MediaLibraryItem | null> {
  const snap = await getFirestore().collection(COLLECTION).doc(id).get();
  if (!snap.exists) return null;
  const data = snap.data()!;
  return {
    id: snap.id,
    name: data.name,
    tags: Array.isArray(data.tags) ? data.tags : [],
    r2Url: data.r2Url,
    r2Key: data.r2Key,
    mimeType: data.mimeType,
    sizeBytes: data.sizeBytes || 0,
    uploadedBy: data.uploadedBy,
    uploadedByName: data.uploadedByName || 'مستخدم',
    createdAt: (data.createdAt as Timestamp | undefined)?.toMillis?.() || 0,
  };
}

const SAMPLE_KEYWORDS = [
  'نموذج', 'مثال', 'عينة', 'sample', 'template', 'form',
  'البيانات المطلوبة', 'بيانات مطلوبة', 'cv جاهز', 'سيرة جاهزة',
  'صورة', 'شاهد', 'وريني', 'ابعت',
];

export function messageRequestsSample(text: string): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  return SAMPLE_KEYWORDS.some((kw) => lower.includes(kw.toLowerCase()));
}

/**
 * Picks the best matching library item by tag overlap with the client message.
 * Returns null if nothing matches well enough.
 */
export async function suggestMediaForMessage(text: string): Promise<MediaLibraryItem | null> {
  if (!messageRequestsSample(text) || getApps().length === 0) return null;
  try {
    const items = await listMediaLibrary();
    if (items.length === 0) return null;
    const lower = text.toLowerCase();
    let best: { item: MediaLibraryItem; score: number } | null = null;
    for (const item of items) {
      let score = 0;
      for (const tag of item.tags) {
        if (lower.includes(tag.toLowerCase())) score += 2;
      }
      if (lower.includes(item.name.toLowerCase())) score += 1;
      if (score > 0 && (!best || score > best.score)) best = { item, score };
    }
    return best ? best.item : null;
  } catch (err) {
    console.warn('[media-library] suggest failed', err);
    return null;
  }
}
