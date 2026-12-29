import { erasureActive } from '../funnel/erasure';
import { gatewayErasureActive } from '../gateway/ownership';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import type { Conversation } from '../funnel/store';
import { GMAIL_FIRST_CONNECT, summaryGmailReconnectAr } from '../funnel/copy';
import { digestSkipReason } from '../daily/store';
import { customerFixableGmailReason, issueConnectLink, OAUTH, type GmailToken } from './oauth';
import { readGmailConfig, SANAD_PUBLIC_ORIGIN } from './config';

type PreparedReconnect = { text: string; generation: number; neverConnectedAtMs?: number };
type ReconnectClaim = GmailToken | { generation: number; neverConnectedAtMs: number };
const neverConnectedDue = (c: Conversation, nowMs: number) => c.transport !== 'sim' && !erasureActive(c.state, c.purge) && !digestSkipReason(c.state)
  && c.state.applyConsent?.decision === 'granted' && (c.gmailConnectNoticeAtMs == null || nowMs - c.gmailConnectNoticeAtMs >= 3 * 86_400_000);

export function reconnectPending(t: GmailToken | undefined, c: Conversation): t is GmailToken {
  return !!t && t.kind === 'customer' && ['disconnected', 'revoked'].includes(t.status)
    && customerFixableGmailReason(t.reason) && t.subjectId === c.subjectId
    && t.reconnectNotice?.generation === t.generation && t.reconnectNotice.summaryId === null
    && !t.reconnectNotice.digestId && !erasureActive(c.state, c.purge) && !digestSkipReason(c.state) && c.state.applyConsent?.decision === 'granted';
}
export async function prepareReconnect(db: Firestore, c: Conversation, convId: string,
  opts: { env?: Record<string, string | undefined>; nowMs: number; morning?: boolean }): Promise<PreparedReconnect | null> {
  const t = (await db.doc(`${OAUTH.tokens}/${convId}`).get()).data() as GmailToken | undefined;
  const never = !t && opts.morning && neverConnectedDue(c, opts.nowMs);
  if (!never && !reconnectPending(t, c)) return null;
  const url = await issueConnectLink(db, convId, { ...opts,
    config: { publicOrigin: readGmailConfig(opts.env)?.publicOrigin ?? SANAD_PUBLIC_ORIGIN } });
  return url ? { text: `${never ? GMAIL_FIRST_CONNECT : summaryGmailReconnectAr()}\n${url}`, generation: t?.generation ?? 0,
    ...(never ? { neverConnectedAtMs: opts.nowMs } : {}) } : null;
}
/** Read before the caller writes. The immutable digest/summary claims the notice in the same transaction. */
export async function claimableReconnect(db: Firestore, tx: Transaction, c: Conversation, convId: string,
  prepared: { generation: number; neverConnectedAtMs?: number } | null): Promise<ReconnectClaim | null> {
  if (!prepared) return null;
  const t = (await tx.get(db.doc(`${OAUTH.tokens}/${convId}`))).data() as GmailToken | undefined;
  const never = prepared.neverConnectedAtMs !== undefined && !t && neverConnectedDue(c, prepared.neverConnectedAtMs);
  if (!never && (!reconnectPending(t, c) || t.generation !== prepared.generation)) return null;
  const g = c.gateway ? (await tx.get(db.doc(`gateway_conversations/${c.gateway.conversationId}`))).data() : null;
  return !c.gateway || (g?.sanad?.owner === 'sanad' && !g.optedOut && !g.sanad.stopped && g.sanad.stopRequestedAtMs == null
    && g.sanad.stopInboundAtMs == null && !gatewayErasureActive(g.sanad))
    ? (never ? { generation: 0, neverConnectedAtMs: prepared.neverConnectedAtMs! } : t!) : null;
}

/** All reads precede this write; no fake grant is created for a never-connected customer. */
export function writeReconnectClaim(db: Firestore, tx: Transaction, convId: string, claim: ReconnectClaim,
  target: { digestId: string } | { summaryId: string }) {
  if ('neverConnectedAtMs' in claim) tx.update(db.doc(`sanad_conversations/${convId}`), { gmailConnectNoticeAtMs: claim.neverConnectedAtMs });
  else tx.update(db.doc(`${OAUTH.tokens}/${convId}`), { reconnectPending: false,
    reconnectNotice: { generation: claim.generation, summaryId: null, ...target } });
}
