import { NextRequest, NextResponse } from 'next/server';
import { isCronAuthorized } from '@/lib/server/cron-auth';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';
export const maxDuration = 480;

/** Cron PAUSED since Dec 17, 2026 (Tanqeeb's firewall blocks the server; DECISIONS #118). When enabled: core wave
 * (engineering + accounting pages) and `?wave=more` (the newer tracks' pages), Sun–Thu before the allocation.
 * Manual runs use the authenticated admin collect-now API. */
export async function GET(request: NextRequest) {
  if (!isCronAuthorized(request.headers.get('authorization'), process.env.CRON_SECRET?.trim())) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    const { runSanadTanqeeb } = await import('@/lib/sanad/jobs/run-tanqeeb');
    return NextResponse.json(await runSanadTanqeeb({ wave: request.nextUrl.searchParams.get('wave') === 'more' ? 'more' : 'core' }));
  } catch {
    sanadLog.error('cron:sanad-tanqeeb-refresh', 'run failed', { errorClass: 'collection_failed' });
    return NextResponse.json({ error: 'run failed' }, { status: 500 });
  }
}
