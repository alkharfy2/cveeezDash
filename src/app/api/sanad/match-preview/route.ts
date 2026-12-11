import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';

/** Admin-only demo against public vacancies and synthetic profiles; no writes or messages. */
export async function GET(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    const { getAdminDb } = await import('@/lib/firebase-admin');
    const { buildMatchPreview } = await import('@/lib/sanad/match/preview-report');
    const report = await buildMatchPreview(getAdminDb(), Date.now());
    return NextResponse.json({ ok: true, report });
  } catch (e) {
    sanadLog.error('match-preview', 'failed', e);
    return NextResponse.json({ error: 'preview failed' }, { status: 500 });
  }
}
