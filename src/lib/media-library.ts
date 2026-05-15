import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';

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
}

export async function listMediaLibrary(): Promise<MediaLibraryItem[]> {
  if (getApps().length === 0) return [];
  try {
    const snap = await getFirestore()
      .collection(COLLECTION)
      .orderBy('createdAt', 'desc')
      .limit(500)
      .get();
    return snap.docs.map((d) => {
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
      };
    });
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
}): Promise<string> {
  const ref = await getFirestore().collection(COLLECTION).add({
    ...input,
    createdAt: Timestamp.now(),
  });
  return ref.id;
}

export async function deleteMediaLibraryItem(id: string): Promise<MediaLibraryItem | null> {
  const ref = getFirestore().collection(COLLECTION).doc(id);
  const snap = await ref.get();
  if (!snap.exists) return null;
  const data = snap.data()!;
  await ref.delete();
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
