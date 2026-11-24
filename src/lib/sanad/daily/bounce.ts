import { createHash } from 'node:crypto';
import { FieldPath, type Firestore } from 'firebase-admin/firestore';
import type { Allocation } from '../alloc/types';
import { releaseAllocation } from '../alloc/ledger';
import { sanadLog } from '../redact';

export const SUPPRESSED_INBOXES = 'sanad_suppressed_inboxes';
/** The shrinking reserved query is its own cursor. Failed rows resume after releaseCursor next tick. */
export async function releaseSuppressedInbox(db: Firestore, inboxKey: string, opts: { nowMs: number; limit?: number; withinBudget?: () => boolean }) {
  const ref = db.collection(SUPPRESSED_INBOXES).doc(inboxKey), suppression = (await ref.get()).data();
  if (!suppression) return 0;
  const limit = Math.min(200, Math.max(1, opts.limit ?? 200));
  let query = db.collection('sanad_allocations').where('inboxKey', '==', inboxKey).where('state', '==', 'reserved')
    .orderBy(FieldPath.documentId()).limit(limit);
  if (suppression.releaseCursor) query = query.startAfter(suppression.releaseCursor);
  const rows = await query.get();
  let handled = 0, cursor: string | null = suppression.releaseCursor ?? null;
  for (const row of rows.docs) {
    if (opts.withinBudget && !opts.withinBudget()) break;
    const a = row.data() as Allocation;
    await releaseAllocation(db, row.id, { reason: 'vacancy_changed', by: 'bounce', atMs: opts.nowMs, applicationId: a.applicationId });
    cursor = row.id; handled++;
  }
  // Check from the beginning: rows refused by the ledger must stay pending, never be silently lost.
  const remaining = await db.collection('sanad_allocations').where('inboxKey', '==', inboxKey).where('state', '==', 'reserved').limit(1).get();
  await ref.update({ releaseCursor: rows.size < limit && handled === rows.size ? null : cursor,
    releasedAtMs: remaining.empty ? opts.nowMs : null });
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
  const reportRef = db.doc(`sanad_bounce_reports/${id}`), suppressionRef = db.collection(SUPPRESSED_INBOXES).doc(a.inboxKey);
  const accepted = await db.runTransaction(async tx => {
    const [report, suppression, current] = await tx.getAll(reportRef, suppressionRef, db.doc(`sanad_allocations/${a.allocId}`));
    if (current.data()?.applicationId !== a.applicationId || current.data()?.state !== 'consumed' || current.data()?.inboxKey !== a.inboxKey) return false;
    if (!report.exists) {
      tx.create(reportRef, { convId, subjectId, inboxKey: a.inboxKey, atMs: opts.atMs });
      if (!suppression.exists) tx.create(suppressionRef, { inboxKey: a.inboxKey, reason: 'customer_bounce', atMs: opts.atMs,
        reports: 1, releasedAtMs: null, releaseCursor: null });
      else tx.update(suppressionRef, { reports: (suppression.data()?.reports ?? 0) + 1, releasedAtMs: null, releaseCursor: null });
    }
    return true;
  });
  if (!accepted) return false;
  await releaseSuppressedInbox(db, a.inboxKey, { nowMs: opts.atMs });
  await db.runTransaction(async tx => {
    const ref = db.doc(`sanad_allocations/${a.allocId}`), current = (await tx.get(ref)).data();
    if (current?.applicationId === a.applicationId && !current.bounce) tx.update(ref, { bounce: { atMs: opts.atMs, by: 'customer' } });
  });
  return true;
}
