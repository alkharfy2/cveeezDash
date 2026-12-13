/**
 * K3 review queue and B6 job-decision audit. Reviewers see customer data here (the tailored PDF, the email, the
 * master CV clauses), so the route that serves this is limited to the configured reviewers and admins.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { allocationDisplayText } from '../alloc/presentation';
import type { Allocation } from '../alloc/types';
import { SANAD_TAILORED_COLLECTION, type TailoredRecord } from '../cv/application';
import { SANAD_CV_MASTERS_COLLECTION, storedMasterDoc } from '../cv/store';
import { reviewCustomerLabels, tailoredRecord } from '../cv/tailor-review';
import { SANAD_FILE_SUBJECTS_COLLECTION } from '../storage/files';
import { inSample, type ReviewConfig } from './config';

const QUEUE_SCAN = 200;
/** Shared by the review page and metrics: only work that can still be sent counts. */
export async function liveReviewItems(db: Firestore, records: TailoredRecord[]) {
  const [allocs, subjects] = await Promise.all([
    records.length ? db.getAll(...records.map(r => db.doc(`sanad_allocations/${r.allocId}`))) : Promise.resolve([]),
    records.length ? db.getAll(...records.map(r => db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(r.subjectId || '-'))) : Promise.resolve([]),
  ]);
  const [postings, vacancies] = await Promise.all([
    records.length ? db.getAll(...records.map(r => db.doc(`sanad_postings/${r.postingId}`)),
      { fieldMask: ['title', 'employerName', 'confidential', 'synthetic'] }) : [],
    records.length ? db.getAll(...records.map(r => db.doc(`sanad_vacancies/${r.vacancyId}`)), { fieldMask: ['synthetic'] }) : [],
  ]);
  return records.flatMap((r, i) => {
    const a = allocs[i]?.data() as Allocation | undefined;
    // Only live work: a released allocation's record can never be sent, so reviewing it is wasted effort.
    if (r.status !== 'needs_review' || !a || a.applicationId !== r.applicationId || a.state !== 'reserved' || subjects[i]?.data()?.revoked === true) return [];
    const post = postings[i]?.data();
    if (post?.synthetic === true || vacancies[i]?.data()?.synthetic === true) return [];
    return [{ record: r, allocation: a, posting: post }];
  });
}
export async function reviewQueue(db: Firestore, nowMs: number) {
  const snap = await db.collection(SANAD_TAILORED_COLLECTION).where('status', '==', 'needs_review')
    .orderBy('createdAtMs', 'desc').limit(QUEUE_SCAN).get();
  const records = snap.docs.map(d => ({ ...d.data() as TailoredRecord, applicationId: d.id }));
  const [live, labels] = await Promise.all([liveReviewItems(db, records), reviewCustomerLabels(db, records.map(r => r.convId))]);
  const items = live.map(({ record: r, allocation: a, posting: post }) => {
    return { applicationId: r.applicationId, channel: r.channel, scope: r.scope, reviewReasons: r.reviewReasons,
      customer: labels.get(r.convId), approvedByCustomer: a.approvedAtMs != null, waitingMs: Math.max(0, nowMs - r.createdAtMs),
      title: allocationDisplayText(post?.title) ?? '', employer: post?.confidential ? null : allocationDisplayText(post?.employerName),
      validationOk: r.validation?.ok === true };
  }).sort((x, y) => Number(y.approvedByCustomer) - Number(x.approvedByCustomer) || y.waitingMs - x.waitingMs);
  return { items, truncated: snap.size >= QUEUE_SCAN };
}

export const REVIEW_ACCESSES = 'sanad_review_accesses';
export async function reviewDetail(db: Firestore, applicationId: string, access?: { by: string; nowMs: number }) {
  const record = (await db.collection(SANAD_TAILORED_COLLECTION).doc(applicationId).get()).data() as TailoredRecord | undefined;
  if (!record || record.status !== 'needs_review') return null;
  const [view, post, master, vacancy] = await Promise.all([tailoredRecord(db, applicationId),
    db.doc(`sanad_postings/${record.postingId}`).get(), db.collection(SANAD_CV_MASTERS_COLLECTION).doc(record.convId).get(),
    db.doc(`sanad_vacancies/${record.vacancyId}`).get()]);
  if (!view) return null;
  const p = post.data(), m = storedMasterDoc(master.data());
  if (p?.synthetic === true || vacancy.data()?.synthetic === true) return null;
  // A detail view may issue a PDF link; this records access to the detail, not a PDF download.
  // Await persistence before returning any customer content to the route.
  if (access) await db.collection(REVIEW_ACCESSES).add({ by: access.by, applicationId,
    subjectId: record.subjectId, atMs: access.nowMs });
  return { ...view, contentHash: record.contentHash, reviewReasons: record.reviewReasons, scope: record.scope,
    post: p ? { title: p.title ?? '', employerName: p.confidential ? null : p.employerName ?? null, city: p.city ?? null,
      applyEmail: p.applyEmail ?? null, applyUrl: p.applyUrl ?? null, description: typeof p.description === 'string' ? p.description.slice(0, 6000) : '' } : null,
    // The customer's own facts: every claim in the CV and the email must come from these.
    masterClauses: m && m.subjectId === record.subjectId && m.current?.hash === record.masterHash
      ? m.current.clauses.map(c => ({ id: c.id, kind: c.kind, text: c.text })) : [] };
}

export const JOB_AUDITS = 'sanad_job_audits';
export const JOB_AUDIT_VERDICTS = ['ok', 'wrong'] as const;
export const JOB_AUDIT_REASONS = ['not_a_job', 'wrong_role', 'wrong_place', 'fee_or_scam', 'wrong_email', 'stale', 'other'] as const;
/** B6 audit: a deterministic sample of the last 7 days' automatic job decisions. Never blocks anything. */
export async function jobAuditQueue(db: Firestore, nowMs: number, config: Pick<ReviewConfig, 'jobSamplePct'>) {
  const snap = await db.collection('sanad_postings').where('lastSeenMs', '>=', nowMs - 7 * 86_400_000)
    .orderBy('lastSeenMs', 'desc').limit(300).get();
  const sampled = snap.docs.filter(d => d.data().synthetic !== true && inSample('job', d.id, config.jobSamplePct));
  const audits = sampled.length ? await db.getAll(...sampled.map(d => db.collection(JOB_AUDITS).doc(d.id))) : [];
  return { items: sampled.filter((_, i) => !audits[i].exists).slice(0, 50).map(d => {
    const p = d.data();
    return { postingId: d.id, source: p.source ?? null, publisher: p.publisher ?? null, title: p.title ?? '',
      employerName: p.employerName ?? null, disposition: p.disposition ?? null, channel: p.channel ?? null,
      reasons: Array.isArray(p.reasons) ? p.reasons.filter((r: unknown) => typeof r === 'string') : [],
      applyEmail: p.applyEmail ?? null, applyUrl: p.applyUrl ?? null, ageLabel: p.ageLabel ?? null,
      description: typeof p.description === 'string' ? p.description.slice(0, 3000) : '' };
  }), done: audits.filter(a => a.exists).length };
}
export async function recordJobAudit(db: Firestore, input: { postingId: string; verdict: typeof JOB_AUDIT_VERDICTS[number];
  reason?: typeof JOB_AUDIT_REASONS[number]; by: string; nowMs: number }): Promise<{ ok: boolean; error?: string }> {
  if (!/^[A-Za-z0-9_-]{1,300}$/.test(input.postingId) || !JOB_AUDIT_VERDICTS.includes(input.verdict)
    || (input.verdict === 'wrong' && !JOB_AUDIT_REASONS.includes(input.reason!))) return { ok: false, error: 'invalid_input' };
  return db.runTransaction(async tx => {
    const [post, audit] = await tx.getAll(db.doc(`sanad_postings/${input.postingId}`), db.collection(JOB_AUDITS).doc(input.postingId));
    if (!post.exists || post.data()?.synthetic === true) return { ok: false, error: 'not_found' };
    if (audit.exists) return { ok: false, error: 'unchanged' };
    tx.create(audit.ref, { postingId: input.postingId, verdict: input.verdict, reason: input.reason ?? null,
      disposition: post.data()?.disposition ?? null, by: input.by, atMs: input.nowMs });
    return { ok: true };
  });
}
