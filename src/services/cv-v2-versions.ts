/**
 * CV version history — client half.
 *
 * Data model:
 *   /cv_documents/{docId}/versions/{versionId}   (written by the Admin SDK)
 *
 * A version is an immutable snapshot of the {profile, document} pair at a
 * point in time. We capture them sparingly:
 *   - Every N minutes of active editing (auto)
 *   - On explicit "Save version" button click
 *
 * The list page shows the last 20, label + relative time + restore button.
 *
 * THIS FILE USED TO TALK TO FIRESTORE DIRECTLY, and none of it worked. It was
 * ported from the cveeez site with the site's path — `users/{uid}/
 * cv-v2-documents/{docId}/versions` — and `firestore.rules` declares no rule
 * for that subcollection. Rules do not cascade, so default-deny refused every
 * read and write; the catch blocks below turned each refusal into a log line
 * and an empty array, so the history panel looked like a CV with no versions
 * rather than a feature that had never once saved. See the long note in
 * /api/cv/versions for why the path moved to the document rather than being
 * patched into the rules file.
 *
 * `uid` stays in every signature and is IGNORED. The route derives the actor
 * from the caller's token; a uid supplied by the browser is not evidence of
 * anything, and accepting one would let any staff member write history as a
 * colleague. Kept as a parameter only so the editor's call sites did not have
 * to change in the same commit that fixed the storage.
 */

import { apiFetch } from '@/lib/api-client';
import { logger } from '@/lib/utils/logger';
import type { Profile, Document } from '@/lib/cv-v2';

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
  _uid: string,
  docId: string,
  snapshot: Omit<CvVersionSnapshot, 'createdAt'>,
): Promise<void> {
  try {
    const res = await apiFetch('/api/cv/versions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        docId,
        versionId: snapshot.id,
        version: {
          label: snapshot.label,
          source: snapshot.source,
          profile: snapshot.profile,
          document: snapshot.document,
        },
      }),
    });
    // THROW on failure. The previous version logged and returned, so the
    // Toolbar's success toast fired on a save that never happened.
    if (!res.ok) throw new Error(`saveVersion ${res.status}`);
  } catch (err) {
    logger.error('[cv-v2] saveVersion failed', err);
    throw err;
  }
}

export async function listVersions(
  _uid: string,
  docId: string,
  max = 20,
): Promise<CvVersionListItem[]> {
  try {
    const res = await apiFetch(`/api/cv/versions?docId=${encodeURIComponent(docId)}`);
    if (!res.ok) throw new Error(`listVersions ${res.status}`);
    const json = await res.json();
    return (Array.isArray(json.versions) ? json.versions : []).slice(0, max);
  } catch (err) {
    logger.error('[cv-v2] listVersions failed', err);
    return [];
  }
}

export async function loadVersion(
  _uid: string,
  docId: string,
  versionId: string,
): Promise<CvVersionSnapshot | null> {
  try {
    const res = await apiFetch(
      `/api/cv/versions?docId=${encodeURIComponent(docId)}&versionId=${encodeURIComponent(versionId)}`,
    );
    if (!res.ok) throw new Error(`loadVersion ${res.status}`);
    const json = await res.json();
    return (json.version ?? null) as CvVersionSnapshot | null;
  } catch (err) {
    logger.error('[cv-v2] loadVersion failed', err);
    return null;
  }
}

export async function deleteVersion(
  _uid: string,
  docId: string,
  versionId: string,
): Promise<void> {
  try {
    const res = await apiFetch(
      `/api/cv/versions?docId=${encodeURIComponent(docId)}&versionId=${encodeURIComponent(versionId)}`,
      { method: 'DELETE' },
    );
    if (!res.ok) throw new Error(`deleteVersion ${res.status}`);
  } catch (err) {
    logger.error('[cv-v2] deleteVersion failed', err);
    throw err;
  }
}
