import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Sanad Phase B — the admin's manual «شغّل التجميع دلوقتي» button (owner request, 2026-11-21).
 * Same run as the daily cron, minus the working-day gate. Admin only. The enable flags, the JSearch monthly
 * cap, the provider's own quota and the per-day search cache still apply, so a second press on the same
 * Cairo day costs no JSearch request. Public job data only; it sends nothing to anyone.
 */
export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    const { runSanadCollection } = await import('@/lib/sanad/jobs/run');
    return NextResponse.json(await runSanadCollection({ manual: true }));
  } catch (e) {
    console.error('[sanad/collect-now] failed', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'run failed' }, { status: 500 });
  }
}
