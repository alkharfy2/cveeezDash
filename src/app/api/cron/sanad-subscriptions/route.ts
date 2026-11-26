import { NextRequest, NextResponse } from 'next/server';
import { isCronAuthorized } from '@/lib/server/cron-auth';
import { sanadLog } from '@/lib/sanad/redact';
import { getAdminDb } from '@/lib/firebase-admin';
import { getSanadRuntime, resolveSanadRuntime } from '@/lib/sanad/config';
import { resumeActivations } from '@/lib/sanad/plans/activate';
import { expireDueSubscriptions } from '@/lib/sanad/plans/expire';
import { sanadPlanDeps } from '@/lib/gateway/sanad-plan-deps';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!isCronAuthorized(request.headers.get('authorization'), secret)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const counts = { activations: { done: 0, abandoned: 0, pending: 0 }, subscriptions: { expired: 0, extended: 0, turns: 0 } };
  try {
    if (!resolveSanadRuntime(process.env, null).enabled) return NextResponse.json(counts);
    const runtime = await getSanadRuntime();
    if (!runtime.enabled) return NextResponse.json(counts);
    const nowMs = Date.now(), deps = sanadPlanDeps(getAdminDb(), runtime);
    counts.activations = await resumeActivations(deps, { nowMs, budgetMs: 20_000 });
    const remainingMs = 50_000 - (Date.now() - nowMs);
    if (remainingMs > 0) counts.subscriptions = await expireDueSubscriptions(deps, { nowMs, budgetMs: remainingMs });
    return NextResponse.json(counts);
  } catch {
    sanadLog.error('cron:sanad-subscriptions', 'tick failed');
    return NextResponse.json(counts, { status: 500 });
  }
}
export const POST = GET;
