import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** The whole run must finish well inside cron.sh's 600 s curl limit (review P14). */
const RUN_BUDGET_MS = 240_000;

/**
 * Sanad Phase B — daily dry collection of public job postings (PLAN.md v1.4 B3, B7).
 *
 * Runs only when ALL hold: CRON_SECRET matches, SANAD_ENABLED=true (and not killed), SANAD_JOBS_COLLECT=true,
 * and today is a Cairo working day. JSearch also needs JSEARCH_API_KEY; Telegram needs nothing. Otherwise it
 * answers 200 "skipped" so the cron log stays quiet. Public data only; it sends nothing to anyone.
 *
 * SANAD_JSEARCH_MONTHLY_CAP (default 200) caps the local ledger; the provider's own remaining quota is
 * checked too, so requests made outside this ledger are respected.
 */
export async function GET(request: NextRequest) {
  const startedAt = Date.now();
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

    const { businessWeekday, businessYmd } = await import('@/lib/tz');
    const { DEFAULT_EG_HOLIDAYS } = await import('@/lib/sanad/jobs/dates');
    const now = Date.now();
    const weekday = businessWeekday(now);
    if (weekday === 'friday' || weekday === 'saturday' || DEFAULT_EG_HOLIDAYS.includes(businessYmd(now))) {
      return NextResponse.json({ ok: true, skipped: 'not_a_working_day' });
    }

    const { getAdminDb } = await import('@/lib/firebase-admin');
    const { collectSeed, collectTelegram } = await import('@/lib/sanad/jobs/collect');
    const { DEFAULT_CAPS } = await import('@/lib/sanad/budget/ledger');
    const db = getAdminDb();
    const deadlineMs = startedAt + RUN_BUDGET_MS;
    const capEnv = Number(process.env.SANAD_JSEARCH_MONTHLY_CAP);
    const caps = Number.isInteger(capEnv) && capEnv >= 0 ? { ...DEFAULT_CAPS.jsearch, total: capEnv } : DEFAULT_CAPS.jsearch;
    const apiKey = process.env.JSEARCH_API_KEY?.trim() ?? '';

    // Telegram first: free, quick, and independent of the paid provider.
    const telegram = await collectTelegram({ db, nowMs: now, deadlineMs }).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
    const jsearch = apiKey ? await collectSeed({ db, nowMs: now, apiKey, caps, deadlineMs }) : { skipped: 'no_key' };
    return NextResponse.json({ ok: true, ms: Date.now() - startedAt, telegram, jsearch });
  } catch (e) {
    console.error('[cron/sanad-jobs-refresh] failed', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'run failed' }, { status: 500 });
  }
}
