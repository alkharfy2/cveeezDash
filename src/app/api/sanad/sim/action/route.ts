import { DAILY_SIM_ACTIONS, runDailySimAction, type DailySimAction } from '@/lib/sanad/daily/sim';
import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { sanadLog } from '@/lib/sanad/redact';
import { simTranscriptView, simReplyView } from '@/lib/sanad/funnel/sim-api';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    const { simContext, simLabel, simIdentity, ownSimConversation } = await import('@/lib/sanad/funnel/sim-api');
    const ctx = await simContext(); if (ctx instanceof NextResponse) return ctx;
    let body: Record<string, unknown>;
    try {
      const json: unknown = await request.json();
      if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error();
      body = json as Record<string, unknown>;
    } catch { return NextResponse.json({ error: 'invalid_input' }, { status: 400 }); }
    const label = simLabel(body.label);
    if (!label) return NextResponse.json({ error: 'invalid_label' }, { status: 400 });
    if (!['activate', 'expire', 'return', 'set_moderator', 'reset', ...DAILY_SIM_ACTIONS].includes(String(body.action))) return NextResponse.json({ error: 'invalid_action' }, { status: 400 });
    const identity = simIdentity(op.uid, label);
    const doc = await ownSimConversation(ctx.db, identity.convId, op.uid);
    if (!doc) return NextResponse.json({ error: 'not_found' }, { status: 404 });
    if ((DAILY_SIM_ACTIONS as readonly string[]).includes(String(body.action))) {
      const result = await runDailySimAction(ctx, { convId: identity.convId, uid: op.uid, action: body.action as DailySimAction, nowMs: Date.now() });
      return NextResponse.json(result, { status: result.status === 'refused' ? 409 : 200 });
    }
    const { conversationRef } = await import('@/lib/sanad/funnel/store');
    if (body.action === 'set_moderator') {
      await conversationRef(ctx.db, identity.convId).update({ 'sim.moderatorActive': Boolean(body.value) });
      return NextResponse.json({ status: 'ok' });
    }
    const { runFunnelTurn, resetSimConversation } = await import('@/lib/sanad/funnel/runner');
    if (body.action === 'reset') {
      await resetSimConversation(ctx.db, ctx.blobStore, identity.convId);
      return NextResponse.json({ status: 'ok' });
    }
    const nowMs = Date.now();
    if (body.action === 'activate' || body.action === 'expire') {
      const { readTranscript } = await import('@/lib/sanad/funnel/store');
      const { subscriptionSummary } = await import('@/lib/sanad/plans/presentation');
      const { subscriptionRef } = await import('@/lib/sanad/plans/store');
      const before = await readTranscript(ctx.db, identity.convId);
      let status: string, kind: string;
      if (body.action === 'activate') {
        if (typeof body.planId !== 'string' || !/^sanad_[a-z0-9_]{1,40}$/.test(body.planId)) return NextResponse.json({ error: 'invalid_plan_id' }, { status: 400 });
        const activationKey = body.activationKey ?? randomUUID();
        if (typeof activationKey !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(activationKey)) return NextResponse.json({ error: 'invalid_activation_key' }, { status: 400 });
        const { activateSanad } = await import('@/lib/sanad/plans/activate');
        const activation = await activateSanad(ctx, { transport: 'sim', convId: identity.convId,
          sim: { staffUid: op.uid, label, chatKey: identity.chatKey, numberKey: identity.numberKey },
          planId: body.planId, activationKey, paymentId: null, paymentMethod: null, test: true, nowMs, by: { uid: op.uid, name: op.name || null } });
        if (activation.status === 'refused') return NextResponse.json({ error: activation.reason }, { status: 409 });
        status = activation.status === 'done' ? 'ok' : 'busy';
        kind = activation.status === 'done' ? activation.kind : 'pending';
      } else {
        const sub = (await subscriptionRef(ctx.db, identity.convId).get()).data();
        if (sub?.status !== 'active') return NextResponse.json({ error: 'no_subscription' }, { status: 404 });
        const { endSubscriptionNow } = await import('@/lib/sanad/plans/expire');
        const result = await endSubscriptionNow(ctx, identity.convId, { by: op.uid, nowMs });
        status = result.ended && result.delivered ? 'ok' : 'busy'; kind = 'expired';
      }
      const [current, transcript, sub] = await Promise.all([ownSimConversation(ctx.db, identity.convId, op.uid),
        readTranscript(ctx.db, identity.convId), subscriptionRef(ctx.db, identity.convId).get()]);
      const previousIds = new Set(before.map(entry => entry.seq));
      return NextResponse.json({ status, kind, subscription: subscriptionSummary(sub.data() as import('@/lib/sanad/plans/types').Subscription | undefined),
        replies: simTranscriptView(transcript.filter(entry => !previousIds.has(entry.seq) && entry.dir === 'out')),
        stage: current?.state.stage ?? doc.state.stage, owner: current?.state.owner ?? doc.state.owner });
    }
    const input = { kind: 'returned_to_sanad' as const, by: op.uid, atMs: nowMs };
    const result = await runFunnelTurn({ ...ctx, nowMs }, { ...identity, transport: 'sim', input,
      synthetic: doc.state.synthetic, sim: { staffUid: op.uid, label } });
    return NextResponse.json({ status: result.status, replies: result.status === 'ok' ? simReplyView(result.replies) : [],
      stage: result.status === 'ok' ? result.state.stage : doc.state.stage, owner: result.status === 'ok' ? result.state.owner : doc.state.owner });
  } catch (error) {
    const { simKnownError } = await import('@/lib/sanad/funnel/sim-api');
    const known = simKnownError(error); if (known) return known;
    sanadLog.error('sim', 'action failed');
    return NextResponse.json({ error: 'sim_failed' }, { status: 500 });
  }
}
