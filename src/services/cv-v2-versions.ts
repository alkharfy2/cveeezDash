/**
 * Firestore service for cveeez 2.0 CV version history.
 *
 * Data model:
 *   /users/{uid}/cv-v2-documents/{docId}/versions/{versionId}
 *
 * A version is an immutable snapshot of the {profile, document} pair at a
 * point in time. We capture them sparingly:
 *   - Every N minutes of active editing (auto)
 *   - On explicit "Save version" button click
 *
 * The list page shows the last 20, label + relative time + restore button.
 */

import {
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  collection,
  getDocs,
  query,
  orderBy,
  limit,
} from 'firebase/firestore';
import { db } from '@/firebase/config';
import { logger } from '@/lib/utils/logger';
import type { Profile, Document } from '@/lib/cv-v2';

const SUBCOLLECTION = 'versions';

export interface CvVersionSnapshot {
  id: string;
  label: string;                    // user-supplied label or "Auto · {timestamp}"
  profile: Profile;
  document: Document;
  createdAt: string;
  source: 'auto' | 'manual';
}

export interface CvVersionListItem {
  id: string;
  label: string;
  createdAt: string;
  source: 'auto' | 'manual';
}

export function newVersionId(): string {
  return `v-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

export async function saveVersion(
  uid: string,
  docId: string,
  snapshot: Omit<CvVersionSnapshot, 'createdAt'>,
): Promise<void> {
  try {
    await setDoc(
      doc(db, 'users', uid, 'cv-v2-documents', docId, SUBCOLLECTION, snapshot.id),
      { ...snapshot, createdAt: new Date().toISOString() },
    );
  } catch (err) {
    logger.error('[cv-v2] saveVersion failed', err);
    throw err;
  }
}

export async function listVersions(
  uid: string,
  docId: string,
  max = 20,
): Promise<CvVersionListItem[]> {
  try {
    const q = query(
      collection(db, 'users', uid, 'cv-v2-documents', docId, SUBCOLLECTION),
      orderBy('createdAt', 'desc'),
      limit(max),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data() as CvVersionSnapshot;
      return {
        id: d.id,
        label: data.label,
        createdAt: data.createdAt,
        source: data.source,
      };
    });
  } catch (err) {
    logger.error('[cv-v2] listVersions failed', err);
    return [];
  }
}

export async function loadVersion(
  uid: string,
  docId: string,
  versionId: string,
): Promise<CvVersionSnapshot | null> {
  try {
    const snap = await getDoc(
      doc(db, 'users', uid, 'cv-v2-documents', docId, SUBCOLLECTION, versionId),
    );
    return snap.exists() ? (snap.data() as CvVersionSnapshot) : null;
  } catch (err) {
    logger.error('[cv-v2] loadVersion failed', err);
    return null;
  }
}

export async function deleteVersion(
  uid: string,
  docId: string,
  versionId: string,
): Promise<void> {
  try {
    await deleteDoc(
      doc(db, 'users', uid, 'cv-v2-documents', docId, SUBCOLLECTION, versionId),
    );
  } catch (err) {
    logger.error('[cv-v2] deleteVersion failed', err);
    throw err;
  }
}
