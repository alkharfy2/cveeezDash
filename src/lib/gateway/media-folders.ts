import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';
import { createUnifiedItem, archiveUnifiedItem, refreshUnifiedFolderMeta } from '../catalog/unified-catalog';

// Catalog folders ("models") for the gateway media library. A folder belongs to a scope
// (a gateway brand id, or 'global'); its items live in media_library tagged with folderId.
// Cover = the folder's FIRST uploaded item.
//
// Owner rule (Oct 2026): folders and items are ARCHIVED, never deleted. Archived ones drop out
// of every list; their R2 files stay because messages already sent to customers link to them.
const FOLDERS = 'gateway_media_folders';

export interface MediaFolder {
  id: string;
  name: string;
  brandScope: string;
  coverUrl: string | null;
  itemCount: number;
  createdAt: number;
  createdBy: string;
}

function toFolder(id: string, data: FirebaseFirestore.DocumentData): MediaFolder {
  return {
    id,
    name: data.name || 'فولدر',
    brandScope: data.brandScope || 'global',
    coverUrl: (data.coverUrl as string | undefined) || null,
    itemCount: data.itemCount || 0,
    createdAt: (data.createdAt as Timestamp | undefined)?.toMillis?.() || 0,
    createdBy: data.createdBy || '',
  };
}

export async function listMediaFolders(scope: string): Promise<MediaFolder[]> {
  if (getApps().length === 0) return [];
  try {
    const snap = await getFirestore().collection(FOLDERS).where('brandScope', '==', scope).limit(500).get();
    return snap.docs
      .filter((d) => !d.data().archivedAt)
      .map((d) => toFolder(d.id, d.data()))
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch (err) {
    console.error('[media-folders] list failed', err);
    return [];
  }
}

export async function createMediaFolder(input: { scope: string; name: string; createdBy: string }): Promise<MediaFolder> {
  const ref = await createUnifiedItem(input.scope, { name: input.name }, { uid: input.createdBy });
  return { id: ref.id, name: input.name, brandScope: input.scope, coverUrl: null, itemCount: 0, createdAt: Date.now(), createdBy: input.createdBy };
}

/** An archived folder is treated as gone for callers (no uploads into it). */
export async function getMediaFolder(folderId: string): Promise<MediaFolder | null> {
  const snap = await getFirestore().collection(FOLDERS).doc(folderId).get();
  if (!snap.exists || snap.data()?.archivedAt) return null;
  return toFolder(snap.id, snap.data()!);
}

/** Recompute cover (oldest live item) + itemCount after an item add/archive. */
export async function refreshFolderMeta(folderId: string): Promise<void> {
  await refreshUnifiedFolderMeta(folderId);
}

/**
 * Archive a folder and every live item in it. Returns how many items were archived.
 * Pages through the folder so a big catalog never stops half-way; items already archived are skipped.
 */
export async function archiveMediaFolder(folderId: string, archivedBy: string): Promise<number> {
  const folder = await getFirestore().collection(FOLDERS).doc(folderId).get();
  if (!folder.exists) throw new Error('الفولدر غير موجود');
  return archiveUnifiedItem(folder.data()?.brandScope || 'global', folderId, { uid: archivedBy });
}
