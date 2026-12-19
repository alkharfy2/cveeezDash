import { NextRequest, NextResponse } from 'next/server';
import { isCronAuthorized } from '@/lib/server/cron-auth';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';
export const maxDuration = 480;

/** 04:10 UTC Sun–Thu; `?retry=1` at 05:00 UTC re-runs today's failed or unstarted queries once (DECISIONS #118/#119).
 * Manual runs use the separate, authenticated admin collect-now API. */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!isCronAuthorized(request.headers.get('authorization'), secret)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    const { runSanadApify } = await import('@/lib/sanad/jobs/run-apify');
    const retry = request.nextUrl.searchParams.get('retry') === '1';
    return NextResponse.json(retry ? await runSanadApify({ retry: true }) : await runSanadApify());
  } catch {
    sanadLog.error('cron:sanad-apify-refresh', 'run failed', { errorClass: 'collection_failed' });
    return NextResponse.json({ error: 'run failed' }, { status: 500 });
  }
}
