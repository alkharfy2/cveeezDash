import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { sanadLog } from '@/lib/sanad/redact';
import { isReviewer, readReviewConfig, saveReviewConfig } from '@/lib/sanad/review/config';
import { decideReview, REVIEW_REJECT_REASONS, type ReviewRejectReason } from '@/lib/sanad/review/decide';
import { JOB_AUDIT_REASONS, JOB_AUDIT_VERDICTS, jobAuditQueue, recordJobAudit, reviewDetail, reviewQueue } from '@/lib/sanad/review/queue';

export const dynamic = 'force-dynamic';
const noStore = { headers: { 'Cache-Control': 'no-store' } };
function failure() {
  sanadLog.error('review:api', 'request failed');
  return NextResponse.json({ error: 'review_failed' }, { status: 500 });
}
/** Reviewers see customer CVs: only the configured reviewers (آيات, آية) and admins pass. */
async function reviewerOnly(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  const db = getAdminDb(), config = await readReviewConfig(db);
  if (op.role !== 'admin' && !isReviewer(config, op.uid)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  return { op, db, config, admin: op.role === 'admin' };
}

export async function GET(request: NextRequest) {
  try {
    const ctx = await reviewerOnly(request);
    if (ctx instanceof NextResponse) return ctx;
    const { db, config, admin } = ctx, nowMs = Date.now();
    const id = request.nextUrl.searchParams.get('id');
    if (id !== null) {
      if (!/^[A-Za-z0-9_-]{1,240}$/.test(id)) return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
      const detail = await reviewDetail(db, id);
      return detail ? NextResponse.json(detail, noStore) : NextResponse.json({ error: 'not_found' }, { status: 404 });
    }
    const [queue, jobs, staff] = await Promise.all([reviewQueue(db, nowMs), jobAuditQueue(db, nowMs, config),
      admin ? db.collection('users').where('isActive', '==', true).select('name', 'role').limit(300).get() : Promise.resolve(null)]);
    return NextResponse.json({ queue, jobs, admin,
      config: { onDutyFromLocal: config.onDutyFromLocal, onDutyUntilLocal: config.onDutyUntilLocal, samplePct: config.samplePct,
        jobSamplePct: config.jobSamplePct, reviewerCount: config.reviewerUids.length, ...(admin ? { reviewerUids: config.reviewerUids } : {}) },
      ...(staff ? { staff: staff.docs.map(d => ({ uid: d.id, name: typeof d.data().name === 'string' ? d.data().name : '', role: d.data().role ?? '' }))
        .filter(u => u.role !== 'client') } : {}) }, noStore);
  } catch { return failure(); }
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'invalid_input' }, { status: 400 }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  try {
    const ctx = await reviewerOnly(request);
    if (ctx instanceof NextResponse) return ctx;
    const { db, op, admin } = ctx, nowMs = Date.now();
    if (body.action === 'decide' && typeof body.applicationId === 'string' && typeof body.contentHash === 'string'
      && (body.verdict === 'approved' || (body.verdict === 'rejected' && REVIEW_REJECT_REASONS.includes(body.reason as ReviewRejectReason)))) {
      const result = await decideReview(db, { applicationId: body.applicationId, contentHash: body.contentHash, verdict: body.verdict,
        ...(body.verdict === 'rejected' ? { reason: body.reason as ReviewRejectReason } : {}), by: op.uid, nowMs });
      return result.ok ? NextResponse.json({ status: result.status })
        : NextResponse.json({ error: result.error }, { status: result.error === 'not_found' ? 404 : result.error === 'invalid_input' ? 400 : 409 });
    }
    if (body.action === 'job' && typeof body.postingId === 'string' && JOB_AUDIT_VERDICTS.includes(body.verdict as 'ok')) {
      const result = await recordJobAudit(db, { postingId: body.postingId, verdict: body.verdict as 'ok' | 'wrong',
        ...(body.verdict === 'wrong' ? { reason: body.reason as typeof JOB_AUDIT_REASONS[number] } : {}), by: op.uid, nowMs });
      return result.ok ? NextResponse.json({ status: 'ok' })
        : NextResponse.json({ error: result.error }, { status: result.error === 'not_found' ? 404 : result.error === 'unchanged' ? 409 : 400 });
    }
    if (body.action === 'config') {
      if (!admin) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
      const { action: _action, ...input } = body;
      const result = await saveReviewConfig(db, input, { by: op.uid, nowMs });
      return result.ok ? NextResponse.json({ status: 'ok' }) : NextResponse.json({ error: 'invalid_input' }, { status: 400 });
    }
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  } catch { return failure(); }
}
