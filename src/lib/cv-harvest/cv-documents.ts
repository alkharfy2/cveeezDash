/**
 * `cv_documents` — the dashboard's own CV store.
 *
 * ── Why not reuse the site's documents ─────────────────────────────────────
 *
 * On cveeez.net a CV belongs to a passwordless shadow user keyed by phone, and
 * everything around it is money bookkeeping: a second send returns 409, the
 * revision recogniser caps at 30 days and 3 revisions, and the dashboard keeps
 * exactly ONE bridge doc id per conversation which it overwrites on every
 * regeneration. Every one of those is correct for a self-serve product that
 * charged for the file, and every one of them makes the owner's fourth button —
 * "edit this client's CV even if months have passed" — impossible.
 *
 * So the document is ORG-owned and TASK-keyed, and lives here. None of those
 * limits exist in this collection because none of them are about editing; they
 * are about billing, and billing already happened when a human sold the job.
 *
 * ── Shape ──────────────────────────────────────────────────────────────────
 *
 *   cv_documents/{docId}
 *     taskId, taskDisplayId, clientName, conversationId, brand
 *     document      the full cv-v2 Document (profile embedded)
 *     createdBy / createdByName / createdAt
 *     lastEditedBy / lastEditedByName / updatedAt
 *     deliveredAt, renderCount
 *
 * `document` is stored whole rather than split across fields: it is what the
 * renderer takes as one object, and a partially-written CV is not a thing the
 * page can draw.
 */

import type { Document as CvDoc } from '@/lib/cv-v2/schema';

export const CV_DOCUMENTS = 'cv_documents';

export interface CvDocumentRecord {
  id: string;
  /** Firestore doc id of the task — the join key for everything. */
  taskId: string;
  /** Display id (#76584310) so support can find it without a lookup. */
  taskDisplayId?: string;
  clientName?: string;
  conversationId?: string | null;
  /**
   * Brand the task belongs to. Stored at creation so every later read can be
   * brand-scoped without re-deriving it — moderators are scoped by
   * allowedBrands[], and a new surface that forgets the gate is exactly how
   * this project leaked across brands before.
   */
  brand?: string | null;

  document: CvDoc;

  createdBy: string;
  createdByName?: string;
  createdAt?: unknown;
  lastEditedBy?: string;
  lastEditedByName?: string;
  updatedAt?: unknown;

  /** Set by the deliver route (phase 4), never by the editor. */
  deliveredAt?: unknown;
  renderCount?: number;
}

/**
 * Firestore has no "latest per task" without an index, and this is read on
 * every task-page load — so the query is (taskId ==, updatedAt desc, limit 1).
 * Needs a composite index on (taskId asc, updatedAt desc).
 */
export const CV_DOCUMENTS_INDEX_HINT = '(taskId ASC, updatedAt DESC)';
