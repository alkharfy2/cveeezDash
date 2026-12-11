import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOperator } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { getAdminDb } from '@/lib/firebase-admin';
import { sanadLog } from '@/lib/sanad/redact';
import { isReviewer, readReviewConfig, saveReviewConfig, REVIEW_CONFIG_PATCH_SCHEMA } from '@/lib/sanad/review/config';
import { decideReview, REVIEW_REJECT_REASONS } from '@/lib/sanad/review/decide';
import { JOB_AUDIT_REASONS, JOB_AUDIT_VERDICTS, jobAuditQueue, recordJobAudit, reviewDetail, reviewQueue } from '@/lib/sanad/review/queue';

export const dynamic = 'force-dynamic';
const noStore = { headers: { 'Cache-Control': 'no-store' } };
const inputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('decide'), applicationId: z.string(), contentHash: z.string(),
    verdict: z.enum(['approved', 'rejected']), reason: z.enum(REVIEW_REJECT_REASONS).optional() }).strict(),
  z.object({ action: z.literal('job'), postingId: z.string(), verdict: z.enum(JOB_AUDIT_VERDICTS),
    reason: z.enum(JOB_AUDIT_REASONS).optional() }).strict(),
  z.object({ action: z.literal('config'), ...REVIEW_CONFIG_PATCH_SCHEMA.shape }).strict(),
]).superRefine((body, ctx) => {
  if (body.action === 'config') return;
  const rejected = body.verdict === 'rejected' || body.verdict === 'wrong';
  if (rejected !== (body.reason !== undefined)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reason'],
    message: 'A reason is required only for a rejection' });
});
function failure() {
  sanadLog.error('review:api', 'request failed');
  return NextResponse.json({ error: 'review_failed' }, { status: 500 });
}
/** Reviewers see customer CVs: only the configured reviewers (آيات, آية) and admins pass. */
async function reviewerOnly(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  const db = getAdminDb(), config = await readReviewConfig(db);
  if (op.role !== 'admin' && (!can(op.access ?? op, 'inbox.view') || !isReviewer(config, op.uid))) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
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
      const detail = await reviewDetail(db, id, { by: ctx.op.uid, nowMs });
      return detail ? NextResponse.json(detail, noStore) : NextResponse.json({ error: 'not_found' }, { status: 404 });
    }
    const [queue, jobs, staff] = await Promise.all([reviewQueue(db, nowMs), jobAuditQueue(db, nowMs, config),
      admin ? db.collection('users').where('isActive', '==', true).select('name', 'role').limit(300).get() : Promise.resolve(null)]);
    return NextResponse.json({ queue, jobs, admin,
      config: { onDutyFromLocal: config.onDutyFromLocal, onDutyUntilLocal: config.onDutyUntilLocal, samplePct: config.samplePct,
        jobSamplePct: config.jobSamplePct, reviewerCount: config.reviewerUids.length, humanReview: config.humanReview, ...(admin ? { reviewerUids: config.reviewerUids } : {}) },
      ...(staff ? { staff: staff.docs.map(d => ({ uid: d.id, name: typeof d.data().name === 'string' ? d.data().name : '', role: d.data().role ?? '' }))
        .filter(u => u.role !== 'client') } : {}) }, noStore);
  } catch { return failure(); }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await reviewerOnly(request);
    if (ctx instanceof NextResponse) return ctx;
    let input: unknown;
    try { input = await request.json(); } catch { return NextResponse.json({ error: 'invalid_input' }, { status: 400 }); }
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
    const body = parsed.data;
    const { db, op, admin } = ctx, nowMs = Date.now();
    if (body.action === 'decide') {
      const result = await decideReview(db, { applicationId: body.applicationId, contentHash: body.contentHash, verdict: body.verdict,
        ...(body.verdict === 'rejected' ? { reason: body.reason } : {}), by: op.uid, nowMs });
      return result.ok ? NextResponse.json({ status: result.status })
        : NextResponse.json({ error: result.error }, { status: result.error === 'not_found' ? 404 : result.error === 'invalid_input' ? 400 : 409 });
    }
    if (body.action === 'job') {
      const result = await recordJobAudit(db, { postingId: body.postingId, verdict: body.verdict,
        ...(body.verdict === 'wrong' ? { reason: body.reason } : {}), by: op.uid, nowMs });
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
