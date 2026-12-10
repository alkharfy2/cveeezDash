import { NextRequest, NextResponse } from 'next/server';
import { isCronAuthorized } from '@/lib/server/cron-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { getSanadRuntime, resolveSanadRuntime } from '@/lib/sanad/config';
import { sanadLog } from '@/lib/sanad/redact';
import { businessYmd } from '@/lib/tz';
import { cairoAt, isWorkingDay, readAllocConfig, readSanadHolidays } from '@/lib/sanad/alloc/config';
import { sweepAllocations } from '@/lib/sanad/alloc/ledger';
import { runAllocation } from '@/lib/sanad/alloc/run';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!isCronAuthorized(request.headers.get('authorization'), secret)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    if (!resolveSanadRuntime(process.env, null).enabled) return NextResponse.json({ skipped: 'disabled' });
    const runtime = await getSanadRuntime();
    if (!runtime.enabled) return NextResponse.json({ skipped: 'disabled' });
    const nowMs = Date.now(), db = getAdminDb(), config = await readAllocConfig(db);
    if (!config.enabled) return NextResponse.json({ skipped: 'alloc_disabled' });
    const holidays = await readSanadHolidays(db);
    const sweep = await sweepAllocations(db, { nowMs, budgetMs: 15_000, limit: 200 });
    const today = businessYmd(nowMs), remaining = 45_000 - (Date.now() - nowMs);
    const inWindow = isWorkingDay(today, holidays) && nowMs >= cairoAt(today, config.runAtLocal)
      && nowMs < cairoAt(today, config.ackDeadlineLocal) - 30 * 60_000;
    const run = inWindow && remaining > 0 ? await runAllocation(db, { nowMs, by: 'cron', mode: 'run', trigger: 'cron', budgetMs: remaining, holidays }) : null;
    sanadLog.info('cron:sanad-allocate', 'tick complete', { flaggedReview: sweep.flaggedReview,
      released: Object.values(sweep.released).reduce((sum, n) => sum + n, 0), reserved: run?.summary?.reserved ?? 0 });
    return NextResponse.json({ sweep, run: run ? { status: run.status, digestYmd: run.digestYmd, summary: run.summary ?? null } : null });
  } catch {
    sanadLog.error('cron:sanad-allocate', 'tick failed');
    return NextResponse.json({ error: 'sanad_allocate_failed' }, { status: 500 });
  }
}
export const POST = GET;
