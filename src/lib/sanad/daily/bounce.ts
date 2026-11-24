import { createHash } from 'node:crypto';
import { FieldPath, type Firestore } from 'firebase-admin/firestore';
import type { Allocation, AllocScope } from '../alloc/types';
import { suppressionWriteId } from '../alloc/keys';
import { releaseAllocation } from '../alloc/ledger';
import { sanadLog } from '../redact';

export const SUPPRESSED_INBOXES = 'sanad_suppressed_inboxes';
/** A test-scope suppression (a staff simulation) must never release or block a live customer's application. */
const covers = (suppressionScope: AllocScope, a: Pick<Allocation, 'scope'>) => suppressionScope === 'live' || a.scope === 'test';

/** `suppressionId` is the document id (the inbox key for a live bounce, `test__<key>` for a staff test bounce).
 * The shrinking reserved query is its own cursor. Failed rows resume after releaseCursor next tick. */
export async function releaseSuppressedInbox(db: Firestore, suppressionId: string, opts: { nowMs: number; limit?: number; withinBudget?: () => boolean }) {
  const ref = db.collection(SUPPRESSED_INBOXES).doc(suppressionId), suppression = (await ref.get()).data();
  if (!suppression) return 0;
  const inboxKey: string = typeof suppression.inboxKey === 'string' ? suppression.inboxKey : suppressionId;
  const scope: AllocScope = suppression.scope === 'test' ? 'test' : 'live';
  const limit = Math.min(200, Math.max(1, opts.limit ?? 200));
  // A test suppression reads test allocations only, so live rows (never touched by it) cannot crowd its pages or its
  // completion check; a live suppression covers every scope.
  const scoped = () => {
    const q = db.collection('sanad_allocations').where('inboxKey', '==', inboxKey).where('state', '==', 'reserved');
    return scope === 'test' ? q.where('scope', '==', 'test') : q;
  };
  let query = scoped().orderBy(FieldPath.documentId()).limit(limit);
  if (suppression.releaseCursor) query = query.startAfter(suppression.releaseCursor);
  const rows = await query.get();
  let handled = 0, cursor: string | null = suppression.releaseCursor ?? null;
  for (const row of rows.docs) {
    if (opts.withinBudget && !opts.withinBudget()) break;
    const a = row.data() as Allocation;
    if (covers(scope, a)) await releaseAllocation(db, row.id, { reason: 'vacancy_changed', by: 'bounce', atMs: opts.nowMs, applicationId: a.applicationId });
    cursor = row.id; handled++;
  }
  // Check from the beginning: rows refused by the ledger must stay pending, never be silently lost.
  const pending = !(await scoped().limit(1).get()).empty;
  await ref.update({ releaseCursor: rows.size < limit && handled === rows.size ? null : cursor,
    releasedAtMs: pending ? null : opts.nowMs });
  return handled;
}
export async function finishSuppressedInboxes(db: Firestore, opts: { nowMs: number; withinBudget: () => boolean }) {
  const pending = await db.collection(SUPPRESSED_INBOXES).where('releasedAtMs', '==', null).limit(50).get();
  let left = 200;
  for (const row of pending.docs) {
    if (!opts.withinBudget() || left <= 0) break;
    try { left -= await releaseSuppressedInbox(db, row.id, { ...opts, limit: left }); }
    catch { sanadLog.error('daily:bounce', 'release pending'); }
  }
}
export async function reportBounce(db: Firestore, convId: string, subjectId: string, a: Allocation, opts: { atMs: number; inboundId: string }) {
  if (!a.inboxKey || a.channel !== 'email' || a.state !== 'consumed' || a.convId !== convId) return false;
  const id = createHash('sha256').update(`${convId}|${subjectId}|${opts.inboundId}`).digest('hex');
  const suppressionId = suppressionWriteId(a.scope, a.inboxKey);
  const reportRef = db.doc(`sanad_bounce_reports/${id}`), suppressionRef = db.collection(SUPPRESSED_INBOXES).doc(suppressionId);
  const accepted = await db.runTransaction(async tx => {
    const [report, suppression, current] = await tx.getAll(reportRef, suppressionRef, db.doc(`sanad_allocations/${a.allocId}`));
    if (current.data()?.applicationId !== a.applicationId || current.data()?.state !== 'consumed' || current.data()?.inboxKey !== a.inboxKey) return false;
    if (!report.exists) {
      tx.create(reportRef, { convId, subjectId, inboxKey: a.inboxKey, scope: a.scope, atMs: opts.atMs });
      if (!suppression.exists) tx.create(suppressionRef, { inboxKey: a.inboxKey, scope: a.scope, reason: 'customer_bounce', atMs: opts.atMs,
        reports: 1, releasedAtMs: null, releaseCursor: null });
      else tx.update(suppressionRef, { reports: (suppression.data()?.reports ?? 0) + 1, releasedAtMs: null, releaseCursor: null });
    }
    return true;
  });
  if (!accepted) return false;
  await releaseSuppressedInbox(db, suppressionId, { nowMs: opts.atMs });
  await db.runTransaction(async tx => {
    const ref = db.doc(`sanad_allocations/${a.allocId}`), current = (await tx.get(ref)).data();
    if (current?.applicationId === a.applicationId && !current.bounce) tx.update(ref, { bounce: { atMs: opts.atMs, by: 'customer' } });
  });
  return true;
}
