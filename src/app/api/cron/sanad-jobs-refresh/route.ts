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
    const apiKey = process.env.JSEARCH_API_KEY?.trim() ?? '';

    const { businessWeekday, businessYmd } = await import('@/lib/tz');
    const { DEFAULT_EG_HOLIDAYS } = await import('@/lib/sanad/jobs/dates');
    const now = Date.now();
    const weekday = businessWeekday(now);
    if (weekday === 'friday' || weekday === 'saturday' || DEFAULT_EG_HOLIDAYS.includes(businessYmd(now))) {
      return NextResponse.json({ ok: true, skipped: 'not_a_working_day' });
    }

    const { getAdminDb } = await import('@/lib/firebase-admin');
    const { collectSeed, collectTelegram } = await import('@/lib/sanad/jobs/collect');
    const db = getAdminDb();
    const jsearch = apiKey ? await collectSeed({ db, nowMs: now, apiKey }) : { skipped: 'no_key' };
    // Telegram is free and independent: a JSearch failure never skips it.
    const telegram = await collectTelegram({ db, nowMs: now }).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
    return NextResponse.json({ ok: true, jsearch, telegram });
  } catch (e) {
    console.error('[cron/sanad-jobs-refresh] failed', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'run failed' }, { status: 500 });
  }
}
