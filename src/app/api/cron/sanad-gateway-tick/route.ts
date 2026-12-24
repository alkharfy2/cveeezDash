import { pendingGatewayConversations } from '@/lib/sanad/gateway/pending';
import { NextRequest, NextResponse } from 'next/server';
import { isCronAuthorized } from '@/lib/server/cron-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { getSanadRuntime, resolveSanadRuntime } from '@/lib/sanad/config';
import { parseGatewaySessions } from '@/lib/sanad/gateway/config';
import { runSanadGatewayWorker, runSanadDispatch } from '@/lib/gateway/sanad-bridge';
import { sanadLog } from '@/lib/sanad/redact';
import { recheckWaitingPayments, remindUnconfirmedPayments, routeSanadHandoffs } from '@/lib/gateway/sanad-handoff';
import { runOfferReminders } from '@/lib/sanad/gateway/offer-reminders';
import { checkSanadSessions } from '@/lib/sanad/gateway/session-health';
import { runSystemHandoffReturns } from '@/lib/sanad/gateway/auto-return';
import { answerWaitingCustomers } from '@/lib/sanad/gateway/unanswered';
import { privateR2Store } from '@/lib/sanad/storage/r2-private';
import { runOutageRetries } from '@/lib/sanad/funnel/outage-retry';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;
// The number sends one message every few seconds, so on a busy day the first send window leaves a queue behind.
// Keep sending until shortly before the next two-minute tick (cron.sh never overlaps a route).
const SEND_UNTIL_MS = 105_000;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!isCronAuthorized(request.headers.get('authorization'), secret)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const counts = { pending: 0, recent: 0, conversations: 0, processed: 0, waiting: 0 };
  try {
    const sessions = parseGatewaySessions();
    // Cheap checks first: an unconfigured production deployment performs zero Firestore reads.
    if (!sessions.size || !resolveSanadRuntime(process.env, null).enabled) return NextResponse.json(counts);
    const runtime = await getSanadRuntime();
    if (!runtime.enabled) return NextResponse.json(counts);
    const started = Date.now();
    await runSystemHandoffReturns({ db: getAdminDb(), get blobStore() { return privateR2Store(); } },
      { nowMs: started, budgetMs: 4000 });
    await checkSanadSessions({ db: getAdminDb(), runtime }, { nowMs: started, sessions });
    // After the returns above, before the queue below: a chat that just came back is answered in this same tick.
    counts.waiting = await answerWaitingCustomers({ db: getAdminDb(), get blobStore() { return privateR2Store(); } },
      { nowMs: Date.now(), sessions, budgetMs: 8000 });
    await runOfferReminders({ db: getAdminDb(), get blobStore() { return privateR2Store(); } }, { nowMs: Date.now(), sessions });
    const { groups, pending, recent } = await pendingGatewayConversations(getAdminDb(), sessions, started);
    counts.pending = pending; counts.recent = recent;
    counts.conversations = groups.size;
    for (const [conversationId, recent] of groups) {
      if (Date.now() - started >= 50_000) break;
      if (recent) continue;
      await runSanadGatewayWorker(conversationId, { dispatch: false });
      counts.processed++;
    }
    // Owner 5-أ: due outage retries (CV build/read), before dispatch so their replies leave in this tick.
    const retryBudget = 30_000 - (Date.now() - started);
    if (retryBudget > 0) await runOutageRetries({ db: getAdminDb(), blobStore: privateR2Store(), runtime },
      { nowMs: Date.now(), budgetMs: retryBudget });
    const remainingMs = 50_000 - (Date.now() - started);
    if (remainingMs > 0) await runSanadDispatch({ budgetMs: Math.max(0, remainingMs - 5_000) });
    const routingBudget = 50_000 - (Date.now() - started);
    if (routingBudget > 0) { await routeSanadHandoffs({ budgetMs: routingBudget }); await recheckWaitingPayments(); await remindUnconfirmedPayments(); }
    const extraMs = SEND_UNTIL_MS - (Date.now() - started);
    if (extraMs > 10_000) await runSanadDispatch({ budgetMs: extraMs });
    return NextResponse.json(counts);
  } catch {
    sanadLog.error('cron:sanad-gateway-tick', 'tick failed');
    return NextResponse.json(counts, { status: 500 });
  }
}

export const POST = GET;
