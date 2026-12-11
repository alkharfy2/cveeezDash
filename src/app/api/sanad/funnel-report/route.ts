import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { getSanadRuntime } from '@/lib/sanad/config';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    if (!(await getSanadRuntime()).enabled) return NextResponse.json({ error: 'disabled' }, { status: 404 });
    const days = Number(request.nextUrl.searchParams.get('days') ?? '7');
    if (!Number.isInteger(days) || days < 1 || days > 30) return NextResponse.json({ error: 'invalid_days' }, { status: 400 });
    const { getAdminDb } = await import('@/lib/firebase-admin');
    const { loadFunnelEvents, summarizeFunnel } = await import('@/lib/sanad/funnel/report');
    const toMs = Date.now(), fromMs = toMs - days * 86_400_000;
    const events = await loadFunnelEvents(getAdminDb(), fromMs, toMs, 5001);
    return NextResponse.json({ fromMs, toMs, summary: summarizeFunnel(events.slice(0, 5000)), truncated: events.length > 5000 });
  } catch {
    sanadLog.error('funnel-report', 'failed');
    return NextResponse.json({ error: 'report failed' }, { status: 500 });
  }
}
