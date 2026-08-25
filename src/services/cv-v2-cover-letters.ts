/**
 * Cover letters — client half.
 *
 * Data model:
 *   /cv_documents/{docId}/cover-letters/{id}   (written by the Admin SDK)
 *
 * Schema:
 *   { id, userId, targetCompany: BilingualText, jobDescriptionSnippet, tone,
 *     letterAr, letterEn, createdAt, updatedAt }
 *
 * Sibling to the version history, and moved for the same reason: the ported
 * path `users/{uid}/cv-v2-cover-letters` has no rule in `firestore.rules`, so
 * default-deny refused every save. The header here used to claim "same auth
 * model (owner-only via existing Firestore rules)" — those rules do not exist
 * in this project, and nothing checked.
 *
 * THE FIRST ARGUMENT IS NOW THE DOCUMENT, not the user. A letter is written
 * against one order's CV and belongs with it, and identity comes from the
 * caller's token on the server rather than from a uid the browser supplies.
 */

import { apiFetch } from '@/lib/api-client';
import { logger } from '@/lib/utils/logger';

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

export async function listCoverLetters(docId: string): Promise<CoverLetterListItem[]> {
  try {
    const res = await apiFetch(`/api/cv/cover-letters?docId=${encodeURIComponent(docId)}`);
    if (!res.ok) throw new Error(`listCoverLetters ${res.status}`);
    const json = await res.json();
    return Array.isArray(json.letters) ? json.letters : [];
  } catch (err) {
    logger.error('[cv-v2] listCoverLetters failed', err);
    return [];
  }
}

export async function loadCoverLetter(docId: string, id: string): Promise<CoverLetterDoc | null> {
  try {
    const res = await apiFetch(
      `/api/cv/cover-letters?docId=${encodeURIComponent(docId)}&id=${encodeURIComponent(id)}`,
    );
    if (!res.ok) throw new Error(`loadCoverLetter ${res.status}`);
    const json = await res.json();
    return (json.letter ?? null) as CoverLetterDoc | null;
  } catch (err) {
    logger.error('[cv-v2] loadCoverLetter failed', err);
    return null;
  }
}

export async function saveCoverLetter(docId: string, letter: CoverLetterDoc): Promise<void> {
  try {
    const res = await apiFetch('/api/cv/cover-letters', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // createdAt is preserved SERVER-side on update — the value held here is
      // React state and does not survive a reload.
      body: JSON.stringify({ docId, letter }),
    });
    if (!res.ok) throw new Error(`saveCoverLetter ${res.status}`);
  } catch (err) {
    logger.error('[cv-v2] saveCoverLetter failed', err);
    throw err;
  }
}

export async function deleteCoverLetter(docId: string, id: string): Promise<void> {
  try {
    const res = await apiFetch(
      `/api/cv/cover-letters?docId=${encodeURIComponent(docId)}&id=${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    );
    if (!res.ok) throw new Error(`deleteCoverLetter ${res.status}`);
  } catch (err) {
    logger.error('[cv-v2] deleteCoverLetter failed', err);
    throw err;
  }
}

export function newCoverLetterId(): string {
  return `cl-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
