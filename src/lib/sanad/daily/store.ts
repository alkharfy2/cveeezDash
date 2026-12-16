import { erasureActive } from '../funnel/erasure';
import type { Firestore } from 'firebase-admin/firestore';
import { businessYmd, formatBusinessTime } from '@/lib/tz';
import type { Conversation } from '../funnel/store';
import type { FunnelState } from '../funnel/types';
import { ALLOC_COL, type Allocation } from '../alloc/types';
import { markApproved, releaseAllocation } from '../alloc/ledger';
import { allocationDisplayText } from '../alloc/presentation';
import { displayJobTitle } from '../jobs/roles';
import { emailDomain, normalizeEmail } from '../jobs/verify';
import { readDailyConfig } from './config';
import type { TailoredRecord } from '../cv/application';
import type { Digest, DigestItem, DigestReply, DigestSelection, SummaryKit } from './types';
import { kitPostText } from '../funnel/copy';

export const DIGESTS = 'sanad_digests';
export interface BounceClarify {
  summaryId: string; subjectId: string; atMs: number; sentAtMs?: number; inboundId?: string; messageRef?: string;
}
export const digestIdFor = (convId: string, ymd: string) => `${convId}_${ymd}`;
export function digestSkipReason(s: FunnelState): string | null {
  return erasureActive(s) || s.stage === 'erased' ? 'erased'
    : s.stoppedAtMs != null || s.stage === 'stopped' ? 'stopped'
    : s.owner !== 'sanad' || s.handoff ? 'handoff' : s.stage !== 'active' ? 'not_active'
    : !s.paid || s.expiredAtMs != null || !s.consent ? 'not_opted_in' : null;
}
export function digestItem(a: Allocation, post: Record<string, unknown>, n: number, confidential = false, contentHash = ''): DigestItem {
  return { n, applicationId: a.applicationId, allocId: a.allocId, channel: a.channel, contentHash,
    // DECISIONS #82: the morning list itself carries a kit item's apply link.
    applyUrl: a.channel === 'kit' && typeof post.applyUrl === 'string' && post.applyUrl ? post.applyUrl : null,
    destinationDomain: a.channel === 'email' && a.applyInbox ? emailDomain(normalizeEmail(a.applyInbox)) : null,
    title: displayJobTitle(allocationDisplayText(post.title)?.replace(/\s+/g, ' ').trim() ?? '') || 'وظيفة',
    employerLabel: confidential || post.confidential === true ? 'جهة سرية'
      : allocationDisplayText(post.employerName)?.replace(/\s+/g, ' ').trim() || 'جهة سرية',
    city: allocationDisplayText(post.city ?? post.governorate) };
}
export function bindDigestSelection(items: readonly DigestItem[], selection: DigestSelection): DigestItem[] | null {
  if (selection.kind !== 'numbers') return [...items];
  if (selection.numbers.some(n => !Number.isSafeInteger(n) || !items.some(i => i.n === n))) return null;
  return [...new Set(selection.numbers)].map(n => items.find(i => i.n === n)!);
}
export async function digestForTurn(db: Firestore, convId: string, digestId: string, nowMs: number): Promise<Digest | null> {
  if (digestId !== digestIdFor(convId, businessYmd(nowMs))) return null;
  const digest = (await db.collection(DIGESTS).doc(digestId).get()).data() as Digest | undefined;
  return digest?.convId === convId && digest.status === 'built' && digest.items.length ? digest : null;
}
export async function digestItemsForTurn(db: Firestore, convId: string, digestId: string, nowMs: number): Promise<DigestItem[] | null> {
  const digest = await digestForTurn(db, convId, digestId, nowMs);
  if (!digest) return null;
  const allocations = await db.getAll(...digest.items.map(item => db.collection(ALLOC_COL.allocations).doc(item.allocId)));
  return digest.items.map((item, index) => {
    const a = allocations[index].data() as Allocation | undefined;
    if (!a || a.applicationId !== item.applicationId || a.convId !== convId || a.digestYmd !== digest.ymd) return item;
    // Before delivery the acknowledgment cutoff also applies; delivered email approvals use their own deadline.
    const approval = a.approvalDeadlineMs ?? a.deliverDeadlineMs;
    const deadline = a.digestDeliveredAtMs === null ? Math.min(a.ackDeadlineMs, approval ?? a.ackDeadlineMs) : approval;
    return deadline == null ? item : { ...item, replyDeadlineLocal: formatBusinessTime(deadline) };
  });
}
export async function replyToDigest(db: Firestore, convId: string, selection: DigestSelection, opts: {
  nowMs: number; inboundAtMs: number; quotedRef?: string;
}): Promise<DigestReply> {
  const config = await readDailyConfig(db), today = businessYmd(opts.nowMs);
  if ((!config.enabled && (await db.doc(`sanad_conversations/${convId}`).get()).data()?.transport !== 'sim') || businessYmd(opts.inboundAtMs) !== today) return { kind: 'clarify' };
  const summary = (await db.doc(`sanad_summaries/${digestIdFor(convId, today)}`).get()).data();
  const conv = (await db.doc(`sanad_conversations/${convId}`).get()).data() as Conversation | undefined;
  // A quote is an explicit binding. Old/unknown messages can never fall back to today's numbers.
  const digest = await digestForTurn(db, convId, digestIdFor(convId, today), opts.nowMs);
  if (opts.quotedRef !== undefined && digest?.messageRef !== opts.quotedRef) return { kind: 'clarify' };
  if (summary?.status === 'built' && summary.subjectId === conv?.subjectId
    && summary.turnCommittedAtMs !== undefined && summary.turnCommittedAtMs <= opts.inboundAtMs) return { kind: opts.quotedRef === undefined ? 'closed' : 'clarify' };
  // One immutable digest per customer/day: a new allocation order can never change these numbers.
  if (!digest || digest.turnCommittedAtMs === undefined || Math.floor(opts.inboundAtMs / 1000) < Math.floor(digest.createdAtMs / 1000)) return { kind: 'clarify' };
  if (!conv || !digestSubjectAvailable(digest, conv) || digestSkipReason(conv.state)) return { kind: 'clarify' };
  if ((digest.messageRef === undefined && digest.deliveredAtMs === undefined)
    || (digest.sentAtMs !== undefined && digest.sentAtMs > opts.inboundAtMs)) return { kind: 'clarify' };
  const chosen = bindDigestSelection(digest.items, selection);
  if (!chosen) return { kind: 'clarify' };
  const result: DigestReply = { kind: 'result', approved: [], awaitingReview: [], refused: [], declined: selection.kind === 'none', summaryAtLocal: config.summaryAtLocal };
  for (const item of chosen) {
    const a = (await db.collection(ALLOC_COL.allocations).doc(item.allocId).get()).data() as Allocation | undefined;
    if (!a || a.applicationId !== item.applicationId || a.convId !== convId || a.digestYmd !== today) {
      result.refused.push({ n: item.n, reason: 'stale_version' }); continue;
    }
    if (selection.kind !== 'none' && a.approvedAtMs != null) {
      // Dec 16 (live, test 3): «كله» sent twice re-approved five kits that were already queued, and the reply promised
      // to apply and to send an evening summary that never came. What already went out is acknowledged as sent.
      const past = a.state === 'authorised' || a.state === 'consumed' || a.state === 'delivered';
      if (past || (a.channel === 'kit' && a.state === 'reserved' && await kitAlreadyQueued(db, convId, a.applicationId))) {
        (result.alreadySent ??= []).push({ n: item.n, channel: a.channel }); continue;
      }
    }
    const deadline = a.approvalDeadlineMs ?? a.deliverDeadlineMs;
    if (selection.kind !== 'none' && (deadline === null || opts.nowMs >= deadline || (a.digestDeliveredAtMs === null && opts.nowMs >= a.ackDeadlineMs))) {
      result.refused.push({ n: item.n, reason: 'approval_deadline' }); continue;
    }
    if (selection.kind === 'none' && a.state !== 'reserved') continue;
    const r = selection.kind === 'none'
      ? await releaseAllocation(db, item.allocId, { reason: 'declined', by: 'customer', atMs: opts.nowMs, applicationId: item.applicationId })
      : await markApproved(db, item.applicationId, { mode: 'customer', by: 'customer', atMs: opts.nowMs, convId, subjectId: digest.subjectId });
    if (r.status === 'updated' || r.status === 'already') {
      if (selection.kind !== 'none') {
        // Bind the Phase I approval to the immutable content the customer saw, never a newer draft.
        const awaitingReview = await db.runTransaction(async tx => {
          const ref = db.collection('sanad_tailored').doc(item.applicationId);
          const record = (await tx.get(ref)).data() as TailoredRecord | undefined;
          if (item.contentHash && record?.contentHash === item.contentHash && record.convId === convId
            // `ready` only: a customer's «1» never clears a needs_review record, that approval is the reviewer's (K3).
            && record.subjectId === digest.subjectId && record.status === 'ready'
            && !record.approval) tx.update(ref, { approval: { contentHash: item.contentHash, atMs: opts.nowMs, by: 'customer' } });
          return record?.status === 'needs_review';
        });
        (awaitingReview ? result.awaitingReview : result.approved).push(item.n);
        if (item.test) result.test = true;
      }
    }
    else result.refused.push({ n: item.n, reason: r.status === 'refused' ? r.reason : 'stale_version' });
  }
  return result;
}

export function digestSubjectAvailable(digest: Digest, conv: Conversation): boolean {
  return !erasureActive(conv.state, conv.purge) && digest.subjectId === conv.subjectId;
}

/**
 * DECISIONS #83: kits the customer approved in today's digest reply, ready to be delivered in
 * the approval turn itself instead of waiting for the evening summary. The gates mirror
 * runSummaries exactly (hash-bound approval, ready record, subject fence); a kit already queued
 * or delivered through any path is never produced twice, and once its allocation leaves
 * `reserved` (delivered) the evening summary no longer lists it.
 */
export async function approvedKitsForTurn(db: Firestore, convId: string, opts: {
  nowMs: number; subjectId: string;
  prepare: (allocId: string) => Promise<TailoredRecord>;
}): Promise<SummaryKit[]> {
  const digest = await digestForTurn(db, convId, digestIdFor(convId, businessYmd(opts.nowMs)), opts.nowMs);
  if (!digest || digest.subjectId !== opts.subjectId) return [];
  const config = await readDailyConfig(db);
  const rows = await db.collection(ALLOC_COL.allocations)
    .where('convId', '==', convId).where('digestYmd', '==', digest.ymd).get();
  const candidates = rows.docs.map(d => d.data() as Allocation)
    .filter(a => (a.scope === 'live' || config.testScope) && a.channel === 'kit'
      && a.state === 'reserved' && a.approvedAtMs != null)
    .sort((a, b) => a.allocId.localeCompare(b.allocId));
  const kits: SummaryKit[] = [];
  for (const a of candidates) {
    const record = await opts.prepare(a.allocId);
    const listed = digest.items.find(i => i.applicationId === a.applicationId);
    if (listed && record.contentHash && (record.contentHash !== listed.contentHash
      || (record.approval && record.approval.contentHash !== record.contentHash))) {
      await db.runTransaction(async tx => {
        const ref = db.doc(`sanad_allocations/${a.allocId}`);
        const current = (await tx.get(ref)).data() as Allocation | undefined;
        if (current?.applicationId === a.applicationId && current.state === 'reserved') tx.update(ref,
          { needsReview: true, reviewReason: 'content_changed_after_approval' });
      });
      continue;
    }
    if (listed?.contentHash && record.status === 'needs_review' && record.applicationId === a.applicationId
      && record.contentHash === listed.contentHash) continue; // Still with the reviewers; the summary holds it.
    if (!listed?.contentHash || record.applicationId !== a.applicationId || record.status !== 'ready'
      || record.convId !== convId || record.channel !== 'kit' || record.subjectId !== opts.subjectId
      || record.approval?.contentHash !== record.contentHash || !record.cv || !record.kit) continue;
    if (await kitAlreadyQueued(db, convId, a.applicationId)) continue;
    const post = (await db.doc(`sanad_postings/${a.sourcePostingId}`).get()).data();
    const postText = kitPostText(post);
    kits.push({ n: listed.n, allocId: a.allocId, applicationId: a.applicationId, title: listed.title,
      employerLabel: listed.employerLabel, ...(a.scope === 'test' ? { test: true as const } : {}),
      fileId: record.cv.fileId, contentHash: record.contentHash,
      coverText: record.kit.cover.text, applyUrl: record.kit.applyUrl,
      ...(postText ? { postText } : {}) });
  }
  return kits;
}

export async function kitAlreadyQueued(db: Firestore, convId: string, applicationId: string): Promise<boolean> {
  const queued = await db.collection('sanad_outbox')
    .where('convId', '==', convId).where('kitApplicationId', '==', applicationId).get();
  return queued.docs.some(d => { const e = d.data();
    // S3#11: needs_review = an expired lease or an ambiguous send; the kit may have arrived. Only an explicit
    // resolution (sent / failed) lets another producer queue it again.
    return e.kitDeliveryPending === true || ['queued', 'sending', 'sent', 'dry_run', 'needs_review'].includes(e.status); });
}
