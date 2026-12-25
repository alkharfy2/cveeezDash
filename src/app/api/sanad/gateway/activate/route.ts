import { NextRequest, NextResponse } from 'next/server';
import { sanadLog } from '@/lib/sanad/redact';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { sanadConversationAccess } from '@/lib/gateway/sanad-conversation-access';
import { recordSanadSale } from '@/lib/gateway/sanad-sale';
import { sanadPlanDeps } from '@/lib/gateway/sanad-plan-deps';
import { runSanadDispatch } from '@/lib/gateway/sanad-bridge';
import { readSanadRuntimeFresh } from '@/lib/sanad/config';
import { dogfoodMode } from '@/lib/sanad/dogfood';
import { parseGatewaySessions } from '@/lib/sanad/gateway/config';
import { activationEligibility } from '@/lib/sanad/gateway/action-rules';
import { GatewayActionError } from '@/lib/sanad/gateway/actions';
import { gatewayIdentity } from '@/lib/sanad/gateway/identity';
import { conversationIdFor } from '@/lib/sanad/funnel/ids';
import { readSanadPlansWithStatus } from '@/lib/sanad/plans/config';
import { activateSanad, resumeActivation, type Activation, type ActivationResult } from '@/lib/sanad/plans/activate';
import { availablePayments } from '@/lib/sanad/plans/payment';
import { activePlans, subscriptionSummary } from '@/lib/sanad/plans/presentation';
import { addToWaitlist, removeFromWaitlist, seatUsage, subscriptionRef } from '@/lib/sanad/plans/store';
import { returningBuyerEligible } from '@/lib/sanad/plans/returning';
import { customerTrack } from '@/lib/sanad/funnel/guided-state';
import type { Subscription } from '@/lib/sanad/plans/types';
import { isSanadTrack } from '@/lib/sanad/tracks';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const unavailable = () => NextResponse.json({ eligible: false, reasonIfNot: 'session_not_allowed', test: true,
  plans: [], payments: [], seats: null, subscription: null, profileTrack: null, waitlisted: false, pendingActivation: null });
function failure(error: unknown) {
  if (error instanceof GatewayActionError) return NextResponse.json({ error: error.message }, { status: error.status });
  sanadLog.error('sanad-activate', 'action failed', { error: error instanceof Error ? error.name : 'UnknownError' });
  return NextResponse.json({ error: 'sanad_action_failed' }, { status: 500 });
}
async function eligibility(ctx: Awaited<ReturnType<typeof sanadConversationAccess>>, role: string) {
  const session = String(ctx.conversation.channelNumberId ?? ''), allowed = parseGatewaySessions().has(session);
  const [sessionDoc, runtime] = await Promise.all([
    allowed ? ctx.db.doc(`sanad_gateway_sessions/${session}`).get() : null,
    readSanadRuntimeFresh(process.env, ctx.db),
  ]);
  return { session, runtime, ...activationEligibility({ conversation: ctx.conversation, allowlisted: allowed,
    mode: sessionDoc?.data()?.mode, runtime, nowMs: Date.now(), role }) };
}
function activationResponse(result: ActivationResult) {
  if (result.status === 'refused') return NextResponse.json({ error: result.reason,
    ...(result.reason === 'sale_failed' && result.detail ? { detail: result.detail } : {}) }, { status: 409 });
  if (result.status === 'pending') return NextResponse.json(result, { status: 202 });
  if (result.status === 'awaiting_approval' || result.status === 'abandoned') return NextResponse.json(result);
  const { status, kind, subscription, stage, saleId } = result;
  return NextResponse.json({ status, kind, subscription, stage, saleId });
}
export async function GET(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  const sessionHint = request.nextUrl.searchParams.get('session');
  if (sessionHint && request.nextUrl.searchParams.get('hasSanad') === 'false' && !parseGatewaySessions().has(sessionHint)) return unavailable();
  try {
    const id = request.headers.get('x-sanad-conversation') ?? request.nextUrl.searchParams.get('conversationId');
    if (typeof id === 'string' && id && !id.includes('/') && id.length <= 512) {
      const quick = (await getAdminDb().doc(`gateway_conversations/${id}`).get()).data();
      if (quick && !quick.sanad && !parseGatewaySessions().has(String(quick.channelNumberId ?? ''))) return unavailable();
    }
    const ctx = await sanadConversationAccess(op, id), e = await eligibility(ctx, op.role);
    const convId = conversationIdFor('gateway', gatewayIdentity(ctx.conversationId, ctx.conversation).chatKey);
    const profileId = ctx.conversation.sanad?.convId;
    const [config, seats, subDoc, profile, wait] = await Promise.all([
      readSanadPlansWithStatus(ctx.db), seatUsage(ctx.db), subscriptionRef(ctx.db, convId).get(),
      typeof profileId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(profileId)
        ? ctx.db.doc(`sanad_conversations/${profileId}`).get() : null,
      ctx.db.doc(`sanad_waitlist/${convId}`).get(),
    ]);
    const sub = subDoc.data() as Subscription | undefined;
    const returningEligible = await returningBuyerEligible(ctx.db, sub, ctx.conversationId, Date.now());
    const pending = sub?.pendingActivationId ? (await ctx.db.doc(`sanad_activations/${sub.pendingActivationId}`).get()).data() as Activation | undefined : null;
    const test = e.runtime.dryRun || dogfoodMode(), plans = activePlans(config.config, test, returningEligible);
    const prices = new Set(plans.map(p => p.priceEgp).filter(price => price !== null));
    const payments = test || !e.eligible || !prices.size ? [] : await availablePayments(ctx.db, prices, Date.now());
    return NextResponse.json({ eligible: e.eligible, ...(e.reasonIfNot ? { reasonIfNot: e.reasonIfNot } : {}),
      test, plans, payments,
      plansReason: !config.valid ? 'plans_config_invalid' : !returningEligible ? 'returning_not_eligible' : null, seats, subscription: subscriptionSummary(sub),
      profileTrack: customerTrack(profile?.data()?.state), waitlisted: wait.data()?.status === 'waiting',
      activationNotice: sub?.activationNotice ?? null,
      pendingActivation: pending && !['done', 'abandoned'].includes(pending.status)
        ? { activationId: pending.activationId, status: pending.status } : null });
  } catch (error) { return failure(error); }
}
export async function POST(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  try {
    let body;
    try { body = await request.json(); } catch { throw new GatewayActionError('invalid_input', 400); }
    if (!body || !['activate', 'resume', 'waitlist', 'unwaitlist'].includes(body.action)) throw new GatewayActionError('invalid_action', 400);
    const ctx = await sanadConversationAccess(op, body.conversationId), e = await eligibility(ctx, op.role);
    if (!e.eligible) throw new GatewayActionError(e.reasonIfNot!);
    const identity = gatewayIdentity(ctx.conversationId, ctx.conversation);
    if (!identity.phone && !identity.lid) throw new GatewayActionError('identity_missing', 422);
    const convId = conversationIdFor('gateway', identity.chatKey), nowMs = Date.now();
    if (body.action === 'waitlist') {
      if (!isSanadTrack(body.track)) throw new GatewayActionError('invalid_track', 400);
      await addToWaitlist(ctx.db, { convId, track: body.track, gatewayConversationId: ctx.conversationId,
        session: e.session, by: op.uid, atMs: nowMs });
      return NextResponse.json({ status: 'ok', waitlisted: true });
    }
    if (body.action === 'unwaitlist') {
      await removeFromWaitlist(ctx.db, convId, { by: op.uid, nowMs });
      return NextResponse.json({ status: 'ok', waitlisted: false });
    }
    const deps = sanadPlanDeps(ctx.db, e.runtime, String(ctx.conversation.brandId ?? 'cveeez'));
    // Dogfood activations are tests (activateSanad forces test=true): no sale, no payment binding.
    const testActivation = e.runtime.dryRun || dogfoodMode();
    const recordSale = testActivation ? undefined : recordSanadSale.bind(null, op);
    let result: ActivationResult;
    if (body.action === 'resume') {
      if (typeof body.activationId !== 'string' || !/^act_[a-f0-9]{40}$/.test(body.activationId)) throw new GatewayActionError('invalid_activation_id', 400);
      const a = (await ctx.db.doc(`sanad_activations/${body.activationId}`).get()).data() as Activation | undefined;
      if (!a || a.convId !== convId || a.gatewayConversationId !== ctx.conversationId) throw new GatewayActionError('activation_not_found', 404);
      // The sale (seller, commission) belongs to whoever pressed «تفعيل سند»: anyone else may only finish the
      // steps after a recorded sale, never book it under their own name.
      result = await resumeActivation(deps, body.activationId, { nowMs, recordSale: a.by?.uid === op.uid ? recordSale : undefined });
    } else {
      if (typeof body.planId !== 'string' || !/^sanad_[a-z0-9_]{1,40}$/.test(body.planId)
        || typeof body.activationKey !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(body.activationKey)
        || !['vodafone_cash', 'instapay', 'e_wallet', 'kashier', 'other'].includes(body.paymentMethod)) throw new GatewayActionError('invalid_input', 400);
      const paymentId = typeof body.paymentId === 'string' ? body.paymentId : null;
      if (!testActivation && !paymentId?.trim()) throw new GatewayActionError('payment_required', 400);
      const expected = body.expected;
      // An old dialog (no terms) must reload rather than confirm a price it may not have shown.
      if (!expected || typeof expected !== 'object' || !(expected.priceEgp === null || Number.isFinite(expected.priceEgp))
        || !Number.isFinite(expected.durationDays) || typeof expected.test !== 'boolean') throw new GatewayActionError('terms_changed', 409);
      result = await activateSanad({ ...deps, recordSale }, { transport: 'gateway', convId,
        gateway: { conversationId: ctx.conversationId, session: e.session, chatKey: identity.chatKey, numberKey: identity.numberKey },
        planId: body.planId, paymentId, activationKey: body.activationKey, paymentMethod: body.paymentMethod,
        test: testActivation, nowMs, isAdmin: op.role === 'admin', by: { uid: op.uid, name: op.name || null },
        expected: { priceEgp: expected.priceEgp, durationDays: expected.durationDays, test: expected.test } });
    }
    try { await runSanadDispatch({ gatewayConversationId: ctx.conversationId }); }
    catch { sanadLog.error('sanad-activate', 'dispatch deferred'); }
    return activationResponse(result);
  } catch (error) { return failure(error); }
}
