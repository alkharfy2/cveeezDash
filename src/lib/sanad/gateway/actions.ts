import { FieldValue, type DocumentData } from 'firebase-admin/firestore';
import type { SanadRuntime } from '../config';
import { conversationIdFor, numberHashFor } from '../funnel/ids';
import { runFunnelTurn, type FunnelTurnDeps } from '../funnel/runner';
import { ensureConversation } from '../funnel/store';
import { actionEligibility, timestampMs, waitingSince, type ModeratorAction } from './action-rules';
import { parseGatewaySessions, SANAD_GATEWAY_SESSIONS_COLLECTION } from './config';
import { gatewayIdentity } from './identity';
import { customerControls, isStaffRequest, listHold, systemReturnDue } from './ownership';
import { queueUnansweredMessages } from './unanswered';
import { uncappedReplies } from '@/lib/gateway/sanad-reply-limit';

export class GatewayActionError extends Error {
  constructor(message: string, public status = 409) { super(message); }
}
export interface GatewayActionDeps extends FunnelTurnDeps {
  runtimeFresh(): Promise<SanadRuntime>;
  authorize?(conversation: DocumentData): void;
  turn?: typeof runFunnelTurn;
}
/** The ownership write is fenced on rollback so a later human decision always wins. */
export async function performGatewayAction(deps: GatewayActionDeps, input: {
  conversationId: string; action: ModeratorAction; uid: string; role: string; atMs: number; automatic?: boolean; expectedSeq?: number;
  /** Taken back without a word: the caller writes to the customer itself. */
  quiet?: boolean;
  /** #180: the daily list goes out now. The request that brought a colleague in stays on the staff's list. */
  listDue?: boolean;
}) {
  const { db } = deps, env = deps.env ?? process.env;
  const ref = db.collection('gateway_conversations').doc(input.conversationId);
  const runtime = await deps.runtimeFresh();
  const written = await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new GatewayActionError('conversation_not_found', 404);
    const g = snap.data()!;
    if (input.automatic && (input.action !== 'return' || runtime.killed || runtime.dryRun
      || g.sanad?.seq !== input.expectedSeq || !(input.listDue ? listHold(g.sanad) === 'return'
        : systemReturnDue(g.sanad, input.atMs, uncappedReplies(g.channelNumberId), waitingSince(g))))) throw new GatewayActionError('automatic_return_fenced');
    deps.authorize?.(g);
    const session = String(g.channelNumberId ?? '');
    const allowed = parseGatewaySessions(env).has(session);
    const sessionDoc = allowed ? await tx.get(db.collection(SANAD_GATEWAY_SESSIONS_COLLECTION).doc(session)) : null;
    const eligibility = actionEligibility({ conversation: g, action: input.action, allowlisted: allowed,
      mode: sessionDoc?.data()?.mode, runtime, nowMs: input.atMs, role: input.role, env });
    if (!eligibility.eligible) throw new GatewayActionError(eligibility.reasonIfNot!);
    const identity = gatewayIdentity(input.conversationId, g);
    if (!identity.phone && !identity.lid) throw new GatewayActionError('identity_missing', 422);
    const seq = (typeof g.sanad?.seq === 'number' ? g.sanad.seq : 0) + 1;
    const sanad = { ...g.sanad, owner: 'sanad', reason: input.action === 'return' ? 'returned' : 'moderator_transfer',
      decidedBy: input.uid, sinceMs: input.atMs, seq, protected: true,
      ...(!g.sanad?.protected ? { protectionStartedAtMs: input.atMs } : {}), handoff: null,
      ...(input.automatic && !input.listDue && g.sanad?.reason === 'handoff' ? { autoReturnedAtMs: input.atMs } : {}) };
    // Nobody took the request: Sanad goes on with the search, and the request stays on the staff's list.
    const clearEscalation = input.action === 'return' && String(g.escalationReason ?? '').startsWith('sanad:') && !(input.automatic && (input.listDue || isStaffRequest(g.sanad)));
    tx.update(ref, { sanad, ...(clearEscalation ? { escalated: false, escalationReason: FieldValue.delete() } : {}) });
    return { g, session, seq, identity, clearEscalation };
  });
  let result, waitingQueued = false;
  // Owner 2-أ: a held customer message is answered on return only if the chat's last message is still theirs.
  const customerWaiting = !input.quiet && written.g.lastMessageDirection !== 'outbound';
  try {
    const convId = conversationIdFor('gateway', written.identity.chatKey, env);
    await ensureConversation(db, { convId, transport: 'gateway', numberHash: numberHashFor(written.identity.numberKey, env),
      nowMs: input.atMs, gateway: { conversationId: input.conversationId, session: written.session } });
    // Messages that arrived while staff held the chat have no Sanad work: queue them, so the customer gets the answer to
    // what they wrote instead of a generic question. An automatic return leaves this to the waiting-customers pass.
    const lastInboundAtMs = timestampMs(written.g.lastInboundAt);
    if (input.action === 'return' && !input.automatic && customerWaiting && lastInboundAtMs !== null) {
      waitingQueued = (await queueUnansweredMessages(db, { gatewayConversationId: input.conversationId, convId, session: written.session,
        sanadSeq: written.seq, lastInboundAtMs, nowMs: input.atMs, env })).result === 'queued';
    }
    result = await (deps.turn ?? runFunnelTurn)({ ...deps, runtime, nowMs: input.atMs }, {
      transport: 'gateway', chatKey: written.identity.chatKey, numberKey: written.identity.numberKey,
      gateway: { gatewayConversationId: input.conversationId, session: written.session, workId: null,
        messageDocId: null, storedFileId: null },
      input: input.action === 'return'
        ? { kind: 'returned_to_sanad', by: input.uid, atMs: input.atMs, customerWaiting,
          ...(waitingQueued ? { replayQueued: true } : {}),
          ...(input.automatic || input.quiet ? { automatic: true, gatewaySeq: written.seq } : {}) }
        : { kind: 'transferred', by: input.uid, atMs: input.atMs, customerWaiting },
    });
    if (result.status !== 'ok') throw new GatewayActionError(`turn_${result.status}`, 500);
  } catch (error) {
    await db.runTransaction(async tx => {
      const current = (await tx.get(ref)).data();
      if (current?.sanad?.seq !== written.seq) return;
      // Keep the privacy barrier even if a turn partially persisted before failing.
      tx.update(ref, { sanad: { ...(written.g.sanad ?? {}), ...customerControls(current?.sanad), owner: written.g.sanad?.owner ?? 'human',
        reason: written.g.sanad?.reason ?? 'action_rollback', decidedBy: written.g.sanad?.decidedBy ?? input.uid,
        sinceMs: written.g.sanad?.sinceMs ?? input.atMs, protected: true,
        ...(!written.g.sanad?.protected ? { protectionStartedAtMs: input.atMs } : {}), seq: written.seq + 1 },
        ...(written.clearEscalation ? { escalated: written.g.escalated ?? false,
          escalationReason: written.g.escalationReason } : {}) });
    });
    throw error;
  }
  return { ok: true, stage: result.state.stage, queuedReplies: result.replies.length, ...(waitingQueued ? { waitingQueued } : {}) };
}
