import { NextRequest, NextResponse } from 'next/server';
import { isCronAuthorized } from '@/lib/server/cron-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { getSanadRuntime, resolveSanadRuntime } from '@/lib/sanad/config';
import { parseGatewaySessions } from '@/lib/sanad/gateway/config';
import { runSanadGatewayWorker, runSanadDispatch } from '@/lib/gateway/sanad-bridge';
import { sanadLog } from '@/lib/sanad/redact';
import { routeSanadHandoffs } from '@/lib/gateway/sanad-handoff';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!isCronAuthorized(request.headers.get('authorization'), secret)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const counts = { pending: 0, recent: 0, conversations: 0, processed: 0 };
  try {
    const sessions = parseGatewaySessions();
    // Cheap checks first: an unconfigured production deployment performs zero Firestore reads.
    if (!sessions.size || !resolveSanadRuntime(process.env, null).enabled) return NextResponse.json(counts);
    if (!(await getSanadRuntime()).enabled) return NextResponse.json(counts);
    const started = Date.now();
    const pending = await getAdminDb().collection('sanad_gateway_work').where('status', '==', 'pending').limit(100).get();
    counts.pending = pending.size;
    const groups = new Map<string, boolean>();
    for (const doc of pending.docs) {
      const item = doc.data();
      if (!sessions.has(item.session)) continue;
      const recent = started - item.createdAtMs < 30_000;
      if (recent) counts.recent++;
      // A recent item holds its whole conversation, preserving order across live/tick workers.
      groups.set(item.gatewayConversationId, (groups.get(item.gatewayConversationId) ?? false) || recent);
    }
    counts.conversations = groups.size;
    for (const [conversationId, recent] of groups) {
      if (Date.now() - started >= 50_000) break;
      if (recent) continue;
      await runSanadGatewayWorker(conversationId, { dispatch: false });
      counts.processed++;
    }
    const remainingMs = 50_000 - (Date.now() - started);
    if (remainingMs > 0) await runSanadDispatch({ budgetMs: Math.max(0, remainingMs - 5_000) });
    const routingBudget = 50_000 - (Date.now() - started);
    if (routingBudget > 0) await routeSanadHandoffs({ budgetMs: routingBudget });
    return NextResponse.json(counts);
  } catch {
    sanadLog.error('cron:sanad-gateway-tick', 'tick failed');
    return NextResponse.json(counts, { status: 500 });
  }
}

export const POST = GET;
