import { NextRequest, NextResponse } from 'next/server';
import { isCronAuthorized } from '@/lib/server/cron-auth';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Sanad Phase B — daily dry collection of public job postings (PLAN.md v1.4 B3, B7).
 *
 * Runs only when ALL hold: CRON_SECRET matches, SANAD_ENABLED=true (and not killed), SANAD_JOBS_COLLECT=true,
 * and today is a Cairo working day. JSearch also needs JSEARCH_API_KEY; Telegram needs nothing. Otherwise it
 * answers 200 "skipped" so the cron log stays quiet. Public data only; it sends nothing to anyone.
 * The run itself lives in `runSanadCollection` (shared with the admin's manual button).
 *
 * SANAD_JSEARCH_MONTHLY_CAP (default 200) caps the local ledger; the provider's own remaining quota is
 * checked too, so requests made outside this ledger are respected.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!isCronAuthorized(request.headers.get('authorization'), secret)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    const { runSanadCollection } = await import('@/lib/sanad/jobs/run');
    return NextResponse.json(await runSanadCollection());
  } catch (e) {
    sanadLog.error('cron:sanad-jobs-refresh', 'failed', e);
    return NextResponse.json({ error: 'run failed' }, { status: 500 });
  }
}
