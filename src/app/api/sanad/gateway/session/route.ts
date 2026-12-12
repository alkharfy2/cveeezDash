import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { readSanadRuntimeFresh } from '@/lib/sanad/config';
import { parseGatewaySessions } from '@/lib/sanad/gateway/config';
import { liveModeReason } from '@/lib/sanad/gateway/action-rules';
import { GatewayActionError } from '@/lib/sanad/gateway/actions';
import { inventoryStep, setGatewayMode } from '@/lib/sanad/gateway/inventory';
import { wahaChatOverviewPage, wahaLidsPage } from '@/lib/gateway/waha-client';
import type { Query } from 'firebase-admin/firestore';
import { reconcileGatewayWebhook } from '@/lib/gateway/session-webhooks';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';
export const maxDuration = 40;
const count = async (q: Query) => (await q.count().get()).data().count;
function failure(error: unknown) {
  if (error instanceof GatewayActionError) return NextResponse.json({ error: error.message }, { status: error.status });
  sanadLog.error('gateway-session', 'failed', { error: error instanceof Error ? error.name : 'UnknownError' });
  return NextResponse.json({ error: 'gateway_session_failed' }, { status: 500 });
}
export async function GET(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    const db = getAdminDb(), sessions = [...parseGatewaySessions()];
    if (!sessions.length) return NextResponse.json({ sessions: [] });
    const runtime = await readSanadRuntimeFresh(process.env, db);
    const rows = await Promise.all(sessions.map(async session => {
      const conversations = db.collection('gateway_conversations').where('channelNumberId', '==', session);
      const outbox = db.collection('sanad_outbox').where('session', '==', session);
      const [doc, label, health, sanadOwned, outboxQueued, outboxNeedsReview, outboxFailed, handoffsPending, workPending] = await Promise.all([
        db.collection('sanad_gateway_sessions').doc(session).get(), db.collection('gateway_sessions').doc(session).get(),
        db.collection('gateway_number_health').doc(session).get(),
        count(conversations.where('sanad.owner', '==', 'sanad')), count(outbox.where('status', '==', 'queued')),
        count(outbox.where('status', '==', 'needs_review')), count(outbox.where('status', '==', 'failed')),
        count(conversations.where('sanad.handoff.status', '==', 'pending')),
        count(db.collection('sanad_gateway_work').where('session', '==', session).where('status', '==', 'pending')),
      ]);
      const d = doc.data(), h = health.data();
      return { session, label: label.data()?.label ?? session, mode: d?.mode ?? 'off', goLiveAtMs: d?.goLiveAtMs ?? null,
        inventory: d?.inventory ?? null, liveDisabledReason: liveModeReason(d?.inventory, runtime),
        health: { consecutiveFailures: h?.consecutiveFailures ?? 0, haltedUntilMs: h?.haltedUntilMs ?? null },
        counts: { sanadOwned, outboxQueued, outboxNeedsReview, outboxFailed, handoffsPending, workPending } };
    }));
    return NextResponse.json({ sessions: rows });
  } catch (error) { return failure(error); }
}
export async function POST(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    let body;
    try { body = await request.json(); } catch { throw new GatewayActionError('invalid_input', 400); }
    if (!body || typeof body.session !== 'string' || !parseGatewaySessions().has(body.session) || body.session.includes('/')) {
      throw new GatewayActionError('session_not_allowed', 400);
    }
    const db = getAdminDb();
    if (body.action === 'inventory_step') {
      const inventory = await inventoryStep({ db, chatsPage: wahaChatOverviewPage, lidsPage: wahaLidsPage },
        body.session, op.uid, body.restart === true);
      return NextResponse.json({ ok: true, inventory });
    }
    if (body.action !== 'set_mode' || !['off', 'transfer_only', 'live'].includes(body.mode)) {
      throw new GatewayActionError('invalid_action', 400);
    }
    if (body.mode !== 'off') {
      try { await reconcileGatewayWebhook(body.session); }
      catch { throw new GatewayActionError('webhook_refresh_failed', 502); }
    }
    await setGatewayMode(db, body.session, body.mode, op.uid, () => readSanadRuntimeFresh(process.env, db));
    return NextResponse.json({ ok: true });
  } catch (error) { return failure(error); }
}
