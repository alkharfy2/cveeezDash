import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';

// Catalog folders ("models") for the gateway media library. A folder belongs to a scope
// (a gateway brand id, or 'global'); its items live in media_library tagged with folderId.
// Cover = the folder's FIRST uploaded item.
const FOLDERS = 'gateway_media_folders';
const ITEMS = 'media_library';

export interface MediaFolder {
  id: string;
  name: string;
  brandScope: string;
  coverUrl: string | null;
  itemCount: number;
  createdAt: number;
  createdBy: string;
}

export async function listMediaFolders(scope: string): Promise<MediaFolder[]> {
  if (getApps().length === 0) return [];
  try {
    const snap = await getFirestore().collection(FOLDERS).where('brandScope', '==', scope).limit(500).get();
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          name: data.name || 'فولدر',
          brandScope: data.brandScope || 'global',
          coverUrl: (data.coverUrl as string | undefined) || null,
          itemCount: data.itemCount || 0,
          createdAt: (data.createdAt as Timestamp | undefined)?.toMillis?.() || 0,
          createdBy: data.createdBy || '',
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch (err) {
    console.error('[media-folders] list failed', err);
    return [];
  }
}

export async function createMediaFolder(input: { scope: string; name: string; createdBy: string }): Promise<MediaFolder> {
  const ref = await getFirestore().collection(FOLDERS).add({
    name: input.name,
    brandScope: input.scope,
    coverUrl: null,
    itemCount: 0,
    createdBy: input.createdBy,
    createdAt: Timestamp.now(),
  });
  return { id: ref.id, name: input.name, brandScope: input.scope, coverUrl: null, itemCount: 0, createdAt: Date.now(), createdBy: input.createdBy };
}

export async function getMediaFolder(folderId: string): Promise<MediaFolder | null> {
  const snap = await getFirestore().collection(FOLDERS).doc(folderId).get();
  if (!snap.exists) return null;
  const data = snap.data()!;
  return {
    id: snap.id,
    name: data.name || 'فولدر',
    brandScope: data.brandScope || 'global',
    coverUrl: (data.coverUrl as string | undefined) || null,
    itemCount: data.itemCount || 0,
    createdAt: (data.createdAt as Timestamp | undefined)?.toMillis?.() || 0,
    createdBy: data.createdBy || '',
  };
}

/** Recompute cover (oldest item) + itemCount after an item add/delete. */
export async function refreshFolderMeta(folderId: string): Promise<void> {
  try {
    const db = getFirestore();
    const snap = await db.collection(ITEMS).where('folderId', '==', folderId).limit(1000).get();
    const items = snap.docs
      .map((d) => ({ url: d.data().r2Url as string, createdAt: (d.data().createdAt as Timestamp | undefined)?.toMillis?.() || 0 }))
      .sort((a, b) => a.createdAt - b.createdAt); // oldest first → cover
    await db.collection(FOLDERS).doc(folderId).set(
      { coverUrl: items[0]?.url || null, itemCount: items.length },
      { merge: true },
    );
  } catch (err) {
    console.error('[media-folders] refreshMeta failed', folderId, err);
  }
}

/** Delete a folder + ALL its items (Firestore + best-effort R2). Returns the deleted item count.
 *  Loops in pages until the folder is empty so a big catalog folder never leaves orphans. */
export async function deleteMediaFolder(folderId: string): Promise<number> {
  const db = getFirestore();
  const { r2Client, R2_BUCKET } = await import('@/lib/r2');
  const { DeleteObjectCommand } = await import('@aws-sdk/client-s3');
  let n = 0;
  for (;;) {
    const snap = await db.collection(ITEMS).where('folderId', '==', folderId).limit(300).get();
    if (snap.empty) break;
    for (const doc of snap.docs) {
      const key = doc.data().r2Key as string | undefined;
      await doc.ref.delete();
      n++;
      if (key) {
        try {
          await r2Client.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: key }));
        } catch (e) {
          console.warn('[media-folders] R2 delete failed (non-fatal)', key, e);
        }
      }
    }
  }
  await db.collection(FOLDERS).doc(folderId).delete(); // only after every item is gone
  return n;
}
