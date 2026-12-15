import { erasureActive } from '../funnel/erasure';
/**
 * K3 reviewer verdicts (brief G12). A `needs_review` tailored record can only go after a person approves these
 * exact bytes: approval flips it to `ready` with `approval.by = 'reviewer'` (the customer's own «1» still has to
 * approve the allocation). A rejection blocks the record for good and releases the allocation (`review_rejected`).
 * Nothing is ever sent unreviewed when no reviewer is on duty: the record simply waits (DECISIONS #70).
 */
import type { Firestore } from 'firebase-admin/firestore';
import { preparedMailbox } from '../cv/prepared-mail';
import { releaseAllocation } from '../alloc/ledger';
import type { Allocation } from '../alloc/types';
import { SANAD_TAILORED_COLLECTION, type TailoredRecord } from '../cv/application';
import type { Conversation } from '../funnel/store';
import { SANAD_FILE_SUBJECTS_COLLECTION } from '../storage/files';

export const REVIEW_REJECT_REASONS = ['invented_claim', 'wrong_match', 'bad_pdf', 'bad_email', 'language', 'other'] as const;
export type ReviewRejectReason = typeof REVIEW_REJECT_REASONS[number];
export const REVIEW_LOG = 'sanad_review_log';
export type ReviewDecision = { ok: true; status: 'approved' | 'rejected' }
  | { ok: false; error: 'invalid_input' | 'not_found' | 'stale' | 'not_reviewable' };

const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,240}$/.test(id);

export async function decideReview(db: Firestore, input: {
  applicationId: string; contentHash: string; verdict: 'approved' | 'rejected'; reason?: ReviewRejectReason; by: string; nowMs: number;
}): Promise<ReviewDecision> {
  if (!validId(input.applicationId) || typeof input.contentHash !== 'string' || !input.contentHash || !input.by.trim()
    || !Number.isFinite(input.nowMs) || !['approved', 'rejected'].includes(input.verdict)
    || (input.verdict === 'rejected' && !REVIEW_REJECT_REASONS.includes(input.reason as ReviewRejectReason))) {
    return { ok: false, error: 'invalid_input' };
  }
  const ref = db.collection(SANAD_TAILORED_COLLECTION).doc(input.applicationId), log = db.collection(REVIEW_LOG).doc();
  const outcome = await db.runTransaction(async tx => {
    const record = (await tx.get(ref)).data() as TailoredRecord | undefined;
    if (!record) return { ok: false, error: 'not_found' } as const;
    // Idempotent retry of a rejection whose release did not finish (crash between the two transactions).
    if (input.verdict === 'rejected' && record.status === 'blocked' && record.review?.verdict === 'rejected'
      && record.review.contentHash === input.contentHash) return { ok: true, status: 'rejected', allocId: record.allocId } as const;
    if (record.status !== 'needs_review') return { ok: false, error: 'not_reviewable' } as const;
    if (record.contentHash !== input.contentHash || (record.approval && record.approval.contentHash !== record.contentHash)) {
      return { ok: false, error: 'stale' } as const;
    }
    const [alloc, conv, subject] = await tx.getAll(db.doc(`sanad_allocations/${record.allocId}`),
      db.doc(`sanad_conversations/${record.convId}`), db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(record.subjectId || '-'));
    const a = alloc.data() as Allocation | undefined, c = conv.data() as Conversation | undefined;
    if (!a || a.applicationId !== record.applicationId || a.state !== 'reserved' || !c || c.subjectId !== record.subjectId
      || erasureActive(c.state, c.purge) || c.state.stoppedAtMs != null || subject.data()?.revoked === true
      || !record.validation?.ok || !record.cv) return { ok: false, error: 'not_reviewable' } as const;
    if (input.verdict === 'approved' && (record.channel !== a.channel || record.channel === 'email' && !preparedMailbox(record, a)))
      return { ok: false, error: 'not_reviewable' } as const;
    const review = { verdict: input.verdict, by: input.by, atMs: input.nowMs, contentHash: record.contentHash,
      ...(input.reason ? { reason: input.reason } : {}) };
    if (input.verdict === 'approved') {
      tx.update(ref, { status: 'ready', review, updatedAtMs: input.nowMs,
        approval: record.approval ?? { contentHash: record.contentHash, atMs: input.nowMs, by: 'reviewer' } });
    } else {
      // A single stable reason: an unchanged re-preparation keeps the rejection instead of rebuilding a reviewable record.
      tx.update(ref, { status: 'blocked', approval: null, review, updatedAtMs: input.nowMs, reasons: ['review_rejected'] });
    }
    // Ids and enums only: the log outlives an erasure as proof of who reviewed what.
    tx.create(log, { applicationId: record.applicationId, convId: record.convId, channel: record.channel, scope: record.scope,
      verdict: input.verdict, reason: input.reason ?? null, reviewReasons: record.reviewReasons, contentHash: record.contentHash,
      by: input.by, atMs: input.nowMs });
    return { ok: true, status: input.verdict, allocId: record.allocId } as const;
  });
  if (!outcome.ok) return outcome;
  if (outcome.status === 'rejected') {
    const released = await releaseAllocation(db, outcome.allocId, { reason: 'review_rejected', by: input.by, atMs: input.nowMs,
      applicationId: input.applicationId });
    if (released.status === 'refused' && released.reason !== 'not_releasable') return { ok: false, error: 'stale' };
  }
  return { ok: true, status: outcome.status };
}
