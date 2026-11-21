import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Sanad Phase B — daily dry collection of public job postings (PLAN.md v1.4 B3).
 *
 * Runs only when ALL hold: CRON_SECRET matches, SANAD_ENABLED=true (and not killed), SANAD_JOBS_COLLECT=true,
 * JSEARCH_API_KEY is set, and today is a Cairo working day. Otherwise it answers 200 "skipped" so the
 * cron log stays quiet. Public data only; it sends nothing to anyone.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get('authorization')?.trim() !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    const { getSanadRuntime } = await import('@/lib/sanad/config');
    const runtime = await getSanadRuntime();
    if (!runtime.enabled || process.env.SANAD_JOBS_COLLECT?.trim().toLowerCase() !== 'true') {
      return NextResponse.json({ ok: true, skipped: 'disabled' });
    }
    const apiKey = process.env.JSEARCH_API_KEY?.trim();
    if (!apiKey) return NextResponse.json({ ok: true, skipped: 'no_key' });

    const { businessWeekday, businessYmd } = await import('@/lib/tz');
    const { DEFAULT_EG_HOLIDAYS } = await import('@/lib/sanad/jobs/dates');
    const now = Date.now();
    const weekday = businessWeekday(now);
    if (weekday === 'friday' || weekday === 'saturday' || DEFAULT_EG_HOLIDAYS.includes(businessYmd(now))) {
      return NextResponse.json({ ok: true, skipped: 'not_a_working_day' });
    }

    const { getAdminDb } = await import('@/lib/firebase-admin');
    const { collectSeed } = await import('@/lib/sanad/jobs/collect');
    const summary = await collectSeed({ db: getAdminDb(), nowMs: now, apiKey });
    return NextResponse.json({ ok: true, ...summary });
  } catch (e) {
    console.error('[cron/sanad-jobs-refresh] failed', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'run failed' }, { status: 500 });
  }
}
