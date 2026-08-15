/**
 * Firestore service for cveeez 2.0 cover letters.
 *
 * Data model:
 *   /users/{uid}/cv-v2-cover-letters/{id}
 *
 * Schema:
 *   { id, userId, targetCompany: BilingualText, jobDescriptionSnippet, tone,
 *     letterAr, letterEn, createdAt, updatedAt }
 *
 * Sibling to /cv-v2-documents — same auth model (owner-only via existing
 * Firestore rules), same ordering by updatedAt.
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
} from 'firebase/firestore';
import { db } from '@/firebase/config';
import { logger } from '@/lib/utils/logger';

const COLLECTION = 'cv-v2-cover-letters';

export interface CoverLetterDoc {
  id: string;
  userId: string;
  targetCompany: { ar: string; en: string };
  jobDescriptionSnippet: string;     // First ~200 chars of JD for the list view
  tone: 'formal' | 'enthusiastic' | 'concise';
  letterAr: string;
  letterEn: string;
  createdAt: string;
  updatedAt: string;
}

export interface CoverLetterListItem {
  id: string;
  targetCompany: { ar: string; en: string };
  tone: CoverLetterDoc['tone'];
  createdAt: string;
  updatedAt: string;
}

export async function listCoverLetters(uid: string): Promise<CoverLetterListItem[]> {
  try {
    const q = query(
      collection(db, 'users', uid, COLLECTION),
      orderBy('updatedAt', 'desc'),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data() as CoverLetterDoc;
      return {
        id: d.id,
        targetCompany: data.targetCompany,
        tone: data.tone,
        createdAt: data.createdAt,
        updatedAt: data.updatedAt,
      };
    });
  } catch (err) {
    logger.error('[cv-v2] listCoverLetters failed', err);
    return [];
  }
}

export async function loadCoverLetter(uid: string, id: string): Promise<CoverLetterDoc | null> {
  try {
    const snap = await getDoc(doc(db, 'users', uid, COLLECTION, id));
    if (!snap.exists()) return null;
    return snap.data() as CoverLetterDoc;
  } catch (err) {
    logger.error('[cv-v2] loadCoverLetter failed', err);
    return null;
  }
}

export async function saveCoverLetter(uid: string, letter: CoverLetterDoc): Promise<void> {
  try {
    const ref = doc(db, 'users', uid, COLLECTION, letter.id);
    // Preserve the ORIGINAL createdAt on update — the caller may not have it
    // (or may pass a placeholder), and clobbering it would permanently lose the
    // real creation time. Read the existing doc and keep its createdAt; fall
    // back to the incoming value (or now) only when this is a brand-new letter.
    const existing = await getDoc(ref);
    const createdAt = existing.exists()
      ? ((existing.data() as CoverLetterDoc).createdAt ?? letter.createdAt)
      : (letter.createdAt || new Date().toISOString());
    await setDoc(
      ref,
      {
        ...letter,
        userId: uid,
        createdAt,
        updatedAt: new Date().toISOString(),
      },
      { merge: false },
    );
  } catch (err) {
    logger.error('[cv-v2] saveCoverLetter failed', err);
    throw err;
  }
}

export async function deleteCoverLetter(uid: string, id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'users', uid, COLLECTION, id));
  } catch (err) {
    logger.error('[cv-v2] deleteCoverLetter failed', err);
    throw err;
  }
}

export function newCoverLetterId(): string {
  return `cl-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
