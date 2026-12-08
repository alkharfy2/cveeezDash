import type { Firestore, Transaction } from 'firebase-admin/firestore';
import type { Conversation } from '../funnel/store';
import { summaryGmailReconnectAr } from '../funnel/copy';
import { digestSkipReason } from '../daily/store';
import { customerFixableGmailReason, issueConnectLink, OAUTH, type GmailToken } from './oauth';
import { readGmailConfig, SANAD_PUBLIC_ORIGIN } from './config';

export function reconnectPending(t: GmailToken | undefined, c: Conversation): t is GmailToken {
  return !!t && t.kind === 'customer' && ['disconnected', 'revoked'].includes(t.status)
    && customerFixableGmailReason(t.reason) && t.subjectId === c.subjectId
    && t.reconnectNotice?.generation === t.generation && t.reconnectNotice.summaryId === null
    && !t.reconnectNotice.digestId && !c.purge && !digestSkipReason(c.state) && c.state.applyConsent?.decision === 'granted';
}
export async function prepareReconnect(db: Firestore, c: Conversation, convId: string,
  opts: { env?: Record<string, string | undefined>; nowMs: number }): Promise<{ text: string; generation: number } | null> {
  const t = (await db.doc(`${OAUTH.tokens}/${convId}`).get()).data() as GmailToken | undefined;
  if (!reconnectPending(t, c)) return null;
  const url = await issueConnectLink(db, convId, { ...opts,
    config: { publicOrigin: readGmailConfig(opts.env)?.publicOrigin ?? SANAD_PUBLIC_ORIGIN } });
  return url ? { text: `${summaryGmailReconnectAr()}\n${url}`, generation: t.generation } : null;
}
/** Read before the caller writes. The immutable digest/summary claims the notice in the same transaction. */
export async function claimableReconnect(db: Firestore, tx: Transaction, c: Conversation, convId: string,
  prepared: { generation: number } | null): Promise<GmailToken | null> {
  if (!prepared) return null;
  const t = (await tx.get(db.doc(`${OAUTH.tokens}/${convId}`))).data() as GmailToken | undefined;
  if (!reconnectPending(t, c) || t.generation !== prepared.generation) return null;
  const g = c.gateway ? (await tx.get(db.doc(`gateway_conversations/${c.gateway.conversationId}`))).data() : null;
  return !c.gateway || (g?.sanad?.owner === 'sanad' && !g.optedOut && !g.sanad.stopped && g.sanad.stopRequestedAtMs == null
    && g.sanad.stopInboundAtMs == null && g.sanad.erasureRequestedAtMs == null && g.sanad.erasureInboundAtMs == null) ? t : null;
}
