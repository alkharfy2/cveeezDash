import type { DocumentData, Firestore, Transaction } from 'firebase-admin/firestore';
import { drawChatStyle, initialConversation } from '../sanad/funnel/store';
import { gatewayIdentity } from '../sanad/gateway/identity';
import { conversationIdFor, numberHashFor, SanadIdKeyMissing } from '../sanad/funnel/ids';

/** Both live and history saves bind the message and advance the indexed clock in the dedup transaction. */
export async function recordProtectedInbound(db: Firestore, tx: Transaction, conversationId: string, session: string,
  gateway: DocumentData, atMs: number, nowMs: number, disconnect = false): Promise<string | null> {
  try {
    const convId = gateway.sanad?.convId ?? conversationIdFor('gateway', conversationId);
    const ref = db.collection('sanad_conversations').doc(convId);
    const live = (await tx.get(ref)).data();
    const pending = disconnect ? { gmailDisconnectPending: true } : {};
    if (live) {
      tx.update(ref, { ...pending, 'state.lastGenuineInboundMs': Math.max(live.state?.lastGenuineInboundMs ?? 0, atMs),
        ...(!live.gateway ? { gateway: { conversationId, session } } : {}) });
      return live.subjectId ?? null;
    }
    // A human takeover or a disabled worker can precede the first funnel turn.
    const identity = gatewayIdentity(conversationId, gateway);
    const doc = initialConversation({ convId, transport: 'gateway', numberHash: numberHashFor(identity.numberKey),
      nowMs, gateway: { conversationId, session }, style: await drawChatStyle(db, tx, convId) });
    doc.state.lastGenuineInboundMs = atMs;
    tx.create(ref, { ...doc, ...pending });
    return doc.subjectId;
  } catch (error) {
    // Missing production pepper must not prevent durable suppression. Never guess a subject.
    if (error instanceof SanadIdKeyMissing) return null;
    throw error;
  }
}
