import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { getAdminDb } from '@/lib/firebase-admin';
import { readSanadRuntimeFresh } from '@/lib/sanad/config';
import { readGmailConfig } from '@/lib/sanad/gmail/config';
import { gmailAdminView, staffConnectLink, staffRevoke, staffSmokeSend } from '@/lib/sanad/gmail/smoke';
import { reviewerAdminView, updateReviewerKey } from '@/lib/sanad/gmail/reviewer-access';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const ACTIONS = ['staff_link', 'staff_test_send', 'staff_revoke', 'reviewer_rotate', 'reviewer_disable'] as const;
function failure() {
  sanadLog.error('gmail:admin', 'request failed');
  return NextResponse.json({ error: 'gmail_failed' }, { status: 500 });
}

export async function GET(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    const db = getAdminDb();
    return NextResponse.json({ ...await gmailAdminView(db, op.uid, { config: readGmailConfig(), nowMs: Date.now() }), reviewer: await reviewerAdminView(db) },
      { headers: { 'Cache-Control': 'no-store' } });
  } catch { return failure(); }
}

/** The admin's OWN staff connection only: a connect link, one test send to the staff test inbox, or revoke. */
export async function POST(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  let body: { action?: unknown } | null;
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'invalid_input' }, { status: 400 }); }
  const action = body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).join() === 'action'
    ? ACTIONS.find(a => a === body!.action) : undefined;
  if (!action) return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  if (action === 'reviewer_rotate' || action === 'reviewer_disable') {
    try { return NextResponse.json({ reviewer: await updateReviewerKey(getAdminDb(), op.uid, action === 'reviewer_rotate' ? 'rotate' : 'disable', Date.now()) },
      { headers: { 'Cache-Control': 'no-store' } }); } catch { return failure(); }
  }
  const config = readGmailConfig();
  if (!config) return NextResponse.json({ error: 'not_configured' }, { status: 409 });
  try {
    const db = getAdminDb(), nowMs = Date.now(), runtime = await readSanadRuntimeFresh(process.env, db);
    if (!runtime.enabled || runtime.killed) return NextResponse.json({ error: 'sanad_off' }, { status: 409 });
    if (action === 'staff_link') {
      const url = await staffConnectLink(db, op.uid, { config, nowMs });
      return url ? NextResponse.json({ url }, { headers: { 'Cache-Control': 'no-store' } }) : NextResponse.json({ error: 'unavailable' }, { status: 409 });
    }
    if (action === 'staff_revoke') return NextResponse.json({ result: await staffRevoke(db, op.uid, { config, nowMs }) });
    return NextResponse.json(await staffSmokeSend(db, op.uid, { config, nowMs }));
  } catch { return failure(); }
}
