import { NextRequest, NextResponse } from 'next/server';
import { requireOperator, type Operator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { canSeeConversation } from '@/lib/whatsapp/ownership';
import { canAccessConversationBrand } from '@/lib/whatsapp/brand-access';
import { hasActiveHuman } from '@/lib/whatsapp/ai-policy';
import { readSanadRuntimeFresh } from '@/lib/sanad/config';
import { parseGatewaySessions } from '@/lib/sanad/gateway/config';
import { actionEligibility } from '@/lib/sanad/gateway/action-rules';
import { GatewayActionError, performGatewayAction } from '@/lib/sanad/gateway/actions';
import { privateR2Store } from '@/lib/sanad/storage/r2-private';
import { runSanadDispatch } from '@/lib/gateway/sanad-bridge';
import type { DocumentData } from 'firebase-admin/firestore';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

async function access(op: Operator, conversationId: unknown) {
  if (typeof conversationId !== 'string' || !conversationId || conversationId.includes('/') || conversationId.length > 512) {
    throw new GatewayActionError('invalid_conversation_id', 400);
  }
  const db = getAdminDb();
  const snap = await db.collection('gateway_conversations').doc(conversationId).get();
  if (!snap.exists) throw new GatewayActionError('conversation_not_found', 404);
  // Same user-document brand scope and own-customer exception as the WAHA inbox routes.
  const userSnap = await db.collection('users').doc(op.uid).get();
  const allowedBrands = userSnap.data()?.allowedBrands as string[] | undefined;
  const authorize = (conv: DocumentData) => {
    if (!canSeeConversation({ ...conv, channel: 'gateway' }, op)) throw new GatewayActionError('forbidden', 403);
    if (!canAccessConversationBrand({ uid: op.uid, role: op.role, allowedBrands }, conv.brandId || 'unknown', conv)) {
      throw new GatewayActionError('forbidden_brand', 403);
    }
  };
  authorize(snap.data()!);
  return { db, conversationId, conversation: snap.data()!, authorize };
}
function failure(error: unknown) {
  if (error instanceof GatewayActionError) return NextResponse.json({ error: error.message }, { status: error.status });
  sanadLog.error('gateway-conversation', 'action failed', { error: error instanceof Error ? error.name : 'UnknownError' });
  return NextResponse.json({ error: 'sanad_action_failed' }, { status: 500 });
}
export async function GET(request: NextRequest) {
  // This negative answer contains no conversation data and needs neither lookup nor authorisation reads.
  const sessionHint = request.nextUrl.searchParams.get('session');
  if (sessionHint && request.nextUrl.searchParams.get('hasSanad') === 'false' && !parseGatewaySessions().has(sessionHint)) {
    return NextResponse.json({ eligible: false, reasonIfNot: 'session_not_allowed', sanad: null, sessionMode: 'off', action: 'transfer' });
  }
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  try {
    // The inbox asks on every opened gateway chat: one read and no authorisation work for chats on numbers Sanad
    // does not serve (the answer carries no conversation data).
    const id = request.nextUrl.searchParams.get('conversationId');
    if (typeof id === 'string' && id && !id.includes('/') && id.length <= 512) {
      const quick = (await getAdminDb().collection('gateway_conversations').doc(id).get()).data();
      if (quick && !quick.sanad && !parseGatewaySessions().has(String(quick.channelNumberId ?? ''))) {
        return NextResponse.json({ eligible: false, reasonIfNot: 'session_not_allowed', sanad: null, sessionMode: 'off', action: 'transfer' });
      }
    }
    const { db, conversation } = await access(op, id);
    const session = String(conversation.channelNumberId ?? '');
    const allowed = parseGatewaySessions().has(session);
    const [sessionDoc, runtime] = await Promise.all([
      allowed ? db.collection('sanad_gateway_sessions').doc(session).get() : null,
      allowed ? readSanadRuntimeFresh(process.env, db) : { enabled: false, killed: false, dryRun: true },
    ]);
    const sessionMode = sessionDoc?.data()?.mode ?? 'off';
    const action = conversation.sanad?.protected === true && conversation.sanad.owner === 'human' ? 'return' : 'transfer';
    return NextResponse.json({ ...actionEligibility({ conversation, action, allowlisted: allowed, mode: sessionMode,
      runtime, nowMs: Date.now(), role: op.role }), sanad: conversation.sanad ?? null, sessionMode, action });
  } catch (error) { return failure(error); }
}
export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  try {
    let body;
    try { body = await request.json(); } catch { throw new GatewayActionError('invalid_input', 400); }
    if (!body || (body.action !== 'transfer' && body.action !== 'return')) throw new GatewayActionError('invalid_action', 400);
    const ctx = await access(op, body.conversationId);
    // Text-only moderator turns need no storage call; initialise private storage only if a turn uses a file.
    let blobs: ReturnType<typeof privateR2Store> | undefined;
    const store = () => blobs ??= privateR2Store();
    const result = await performGatewayAction({ db: ctx.db, blobStore: {
      put: (key, bytes, contentType) => store().put(key, bytes, contentType),
      get: key => store().get(key), delete: key => store().delete(key),
    }, authorize: ctx.authorize,
      runtimeFresh: () => readSanadRuntimeFresh(process.env, ctx.db),
      moderatorActive: () => hasActiveHuman(String(ctx.conversation.brandId ?? 'unknown')) },
    { conversationId: ctx.conversationId, action: body.action, uid: op.uid, role: op.role, atMs: Date.now() });
    // A dispatch failure leaves the committed, durable outbox for the tick to resume.
    try { await runSanadDispatch({ gatewayConversationId: ctx.conversationId }); }
    catch (error) { sanadLog.error('gateway-conversation', 'dispatch deferred', { error: error instanceof Error ? error.name : 'UnknownError' }); }
    const current = await ctx.db.collection('gateway_conversations').doc(ctx.conversationId).get().catch(() => null);
    return NextResponse.json({ ...result, ...(current ? { sanad: current.data()?.sanad ?? null } : {}) });
  } catch (error) { return failure(error); }
}
