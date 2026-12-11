import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { getAdminDb } from '@/lib/firebase-admin';
import { metricsView } from '@/lib/sanad/metrics/view';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';
export async function GET(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const scope = request.nextUrl.searchParams.get('scope') ?? 'live';
  if (scope !== 'live' && scope !== 'test') return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  try {
    return NextResponse.json(await metricsView(getAdminDb(), Date.now(), { scope }), { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    sanadLog.error('metrics:admin', 'request failed');
    return NextResponse.json({ error: 'metrics_failed' }, { status: 500 });
  }
}
