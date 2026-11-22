import type { Firestore } from 'firebase-admin/firestore';
import { conversationIdFor, numberHashFor, simChatKey, simNumberKey } from '../funnel/ids';
import { ensureConversation, type Conversation } from '../funnel/store';
import type { FunnelTurnRequest } from '../funnel/runner';
import { gatewayIdentity } from '../gateway/identity';
import type { Subscription } from './types';

/** Reconstruct private transport identities from authoritative documents, never from a hashed number. */
export async function subscriptionTransport(db: Firestore, sub: Subscription, env: Record<string, string | undefined>, nowMs: number):
Promise<Omit<FunnelTurnRequest, 'input'> | null> {
  const conversation = (await db.doc(`sanad_conversations/${sub.convId}`).get()).data() as Conversation | undefined;
  if (sub.transport === 'sim') {
    const sim = sub.sim ?? conversation?.sim;
    if (!sim) return null;
    const chatKey = simChatKey(sim.staffUid, sim.label), numberKey = simNumberKey(sim.staffUid, sim.label);
    if (conversationIdFor('sim', chatKey, env) !== sub.convId) return null;
    return { transport: 'sim', chatKey, numberKey, sim: { staffUid: sim.staffUid, label: sim.label }, synthetic: conversation?.state.synthetic };
  }
  const id = sub.gatewayConversationId ?? conversation?.gateway?.conversationId;
  if (!id) return null;
  const g = (await db.doc(`gateway_conversations/${id}`).get()).data();
  if (!g) return null;
  const identity = gatewayIdentity(id, g), session = sub.session ?? conversation?.gateway?.session ?? String(g.channelNumberId ?? '');
  if ((!identity.phone && !identity.lid) || !session || conversationIdFor('gateway', identity.chatKey, env) !== sub.convId) return null;
  await ensureConversation(db, { convId: sub.convId, transport: 'gateway', numberHash: numberHashFor(identity.numberKey, env), nowMs,
    gateway: { conversationId: id, session } });
  return { transport: 'gateway', chatKey: identity.chatKey, numberKey: identity.numberKey,
    gateway: { gatewayConversationId: id, session, workId: null, messageDocId: null, storedFileId: null } };
}
