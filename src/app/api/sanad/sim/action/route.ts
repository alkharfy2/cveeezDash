import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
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
    if (!['activate', 'return', 'set_moderator', 'reset'].includes(String(body.action))) return NextResponse.json({ error: 'invalid_action' }, { status: 400 });
    const identity = simIdentity(op.uid, label);
    const doc = await ownSimConversation(ctx.db, identity.convId, op.uid);
    if (!doc) return NextResponse.json({ error: 'not_found' }, { status: 404 });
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
    const activationId = body.activationId ?? `sim_${randomUUID()}`;
    if (typeof activationId !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(activationId)) return NextResponse.json({ error: 'invalid_activation_id' }, { status: 400 });
    const nowMs = Date.now();
    const input = body.action === 'activate' ? { kind: 'activated' as const, activationId, by: op.uid, atMs: nowMs }
      : { kind: 'returned_to_sanad' as const, by: op.uid, atMs: nowMs };
    const result = await runFunnelTurn({ ...ctx, nowMs }, { ...identity, transport: 'sim', input,
      synthetic: doc.state.synthetic, sim: { staffUid: op.uid, label } });
    return NextResponse.json({ status: result.status, replies: result.status === 'ok' ? result.replies : [],
      stage: result.status === 'ok' ? result.state.stage : doc.state.stage, owner: result.status === 'ok' ? result.state.owner : doc.state.owner });
  } catch (error) {
    const { simKnownError } = await import('@/lib/sanad/funnel/sim-api');
    const known = simKnownError(error); if (known) return known;
    sanadLog.error('sim', 'action failed');
    return NextResponse.json({ error: 'sim_failed' }, { status: 500 });
  }
}
