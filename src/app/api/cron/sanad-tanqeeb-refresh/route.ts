import { NextRequest, NextResponse } from 'next/server';
import { isCronAuthorized } from '@/lib/server/cron-auth';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';
export const maxDuration = 480;

/** 07:00 UTC Sun–Thu (engineering + accounting pages); `?wave=more` at 07:45 UTC reads the newer tracks' pages.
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
