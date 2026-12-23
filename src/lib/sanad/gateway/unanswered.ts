import { randomUUID } from 'node:crypto';
import { FieldPath, FieldValue, type DocumentData, type Firestore, type Query } from 'firebase-admin/firestore';
import { readSanadRuntimeFresh } from '../config';
import * as copy from '../funnel/copy';
import { erasureActive } from '../funnel/erasure';
import { gmailDisconnectRequest, isErasureRequest, isStopRequest } from '../funnel/grammar';
import { conversationIdFor } from '../funnel/ids';
import { runFunnelTurn } from '../funnel/runner';
import { conversationRef, type Conversation } from '../funnel/store';
import { sanadLog } from '../redact';
import { readCustomerKill } from '../safety/kill';
import { timestampMs } from './action-rules';
import type { GatewayActionDeps } from './actions';
import { SANAD_GATEWAY_SESSIONS_COLLECTION } from './config';
import { gatewayIdentity } from './identity';
import { gatewayInboundId, gatewayWorkId } from './ids';
import { gatewayErasureActive, type GatewaySanadField } from './ownership';
import { buildGatewayWorkItem, gatewayInboundKind, SANAD_GATEWAY_WORK_COLLECTION } from './work';

// Campaign 2026-12-22: 88 of 289 chats ended with a customer message nobody answered. Messages that arrive while staff
// hold a chat create no Sanad work, and a reply that could not leave is never retried, so a chat that came back to Sanad
// stayed silent until the customer wrote again. Each such message is now picked up exactly once.
const MIN_AGE_MS = 3 * 60_000, MAX_AGE_MS = 36 * 60 * 60_000, FRESH_MS = 30 * 60_000;
const MAX_REPLAYED = 5, PAGE = 25, PER_PASS = 6;
/** The reply was refused or dropped before it left. `needs_review` may have reached the customer, so it is not here;
 * neither is a question the customer had just received (`duplicate_prompt`, `prompt_superseded`). */
const NEVER_LEFT: ReadonlySet<string> = new Set(['send_denied', 'not_owner', 'owner_changed', 'transport_rejected', 'worker_failed', 'recovery_stale']);
const HANDOFF_NOTICES: ReadonlySet<string> = new Set([copy.HANDOFF_GENERIC, copy.HANDOFF_CV_ON_SHIFT, copy.HANDOFF_CV_OFF_SHIFT,
  copy.HANDOFF_SUB_ON_SHIFT, copy.HANDOFF_SUB_OFF_SHIFT]);
const cairoHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', hourCycle: 'h23' });

/** Customer messages after our last one, oldest first. */
async function customerTail(db: Firestore, gatewayConversationId: string): Promise<{ tail: DocumentData[]; lastOut: DocumentData | null }> {
  const rows = (await db.collection('gateway_messages').where('conversationId', '==', gatewayConversationId)
    .orderBy('timestamp', 'desc').limit(20).get()).docs.map(d => ({ ...d.data(), docId: d.id }) as DocumentData);
  const out = rows.findIndex(m => m.direction !== 'inbound');
  return { tail: rows.slice(0, out < 0 ? rows.length : out).slice(0, MAX_REPLAYED).reverse(), lastOut: rows[out] ?? null };
}

/** Queue the waiting messages Sanad never read as ordinary work, fenced on the ownership and the message seen here.
 * `answered`: all were read. `busy`: something else is already handling the chat, or it changed meanwhile. */
export async function queueUnansweredMessages(db: Firestore, input: {
  gatewayConversationId: string; convId: string; session: string; sanadSeq: number; lastInboundAtMs: number; nowMs: number;
  env?: Record<string, string | undefined>;
}): Promise<{ result: 'queued' | 'answered' | 'busy'; lastInboundId: string | null; lastOut: DocumentData | null }> {
  const { tail, lastOut } = await customerTail(db, input.gatewayConversationId);
  const items = tail.filter(m => typeof m.providerMessageId === 'string' && m.providerMessageId && timestampMs(m.timestamp) !== null)
    .map(m => ({ m, inboundId: gatewayInboundId(input.session, m.providerMessageId, input.env) }));
  const lastInboundId = items.at(-1)?.inboundId ?? null;
  if (!items.length) return { result: 'answered', lastInboundId, lastOut };
  const gatewayRef = db.collection('gateway_conversations').doc(input.gatewayConversationId);
  const work = db.collection(SANAD_GATEWAY_WORK_COLLECTION), seen = conversationRef(db, input.convId).collection('inbound');
  const result = await db.runTransaction(async tx => {
    const [gateway, ...rest] = await tx.getAll(gatewayRef, ...items.map(i => seen.doc(i.inboundId)), ...items.map(i => work.doc(gatewayWorkId(i.inboundId))));
    const g = gateway.data(), s = g?.sanad as GatewaySanadField | undefined;
    if (!s || s.owner !== 'sanad' || s.seq !== input.sanadSeq || timestampMs(g!.lastInboundAt) !== input.lastInboundAtMs) return 'busy';
    if (rest.slice(items.length).some(d => d.data()?.status === 'pending')) return 'busy';
    const unread = items.filter((_, i) => !rest[i].exists);
    if (!unread.length) return 'answered';
    // Never bring back a message from before an erasure or a STOP.
    const barrier = Math.max(s.erasureInboundAtMs ?? 0, s.erasureRequestedAtMs ?? 0, s.stopInboundAtMs ?? 0, s.stopRequestedAtMs ?? 0, s.lastStopAtMs ?? 0);
    const usable = unread.filter(({ m }) => timestampMs(m.timestamp)! > barrier);
    let seq = g!.sanadInputSeq ?? 0;
    for (const { m, inboundId } of usable) {
      const text = String(m.content?.text || m.content?.caption || ''), atMs = timestampMs(m.timestamp)!;
      tx.set(work.doc(gatewayWorkId(inboundId)), { ...buildGatewayWorkItem({ session: input.session,
        gatewayConversationId: input.gatewayConversationId, messageDocId: m.docId, inboundId, atMs,
        kind: gatewayInboundKind(m.type, m.content?.mimeType ?? null),
        control: isErasureRequest(text) ? 'erasure' : isStopRequest(text) ? 'stop' : gmailDisconnectRequest(text) ? 'gmail_disconnect' : null,
        ...(m.quotedRef ? { quotedRef: m.quotedRef } : {}) }, input.nowMs),
      // They waited long enough: the tick must not hold them back as messages that have just arrived.
      createdAtMs: atMs, seq: ++seq, replay: true });
    }
    tx.update(gatewayRef, { 'sanad.waitingHandledAtMs': input.lastInboundAtMs, ...(usable.length ? { sanadInputSeq: seq } : {}) });
    return usable.length ? 'queued' : 'busy';
  });
  return { result, lastInboundId, lastOut };
}

/** Did the reply to this message fail to leave? */
async function replyNeverLeft(db: Firestore, convId: string, inboundId: string): Promise<boolean> {
  const replies = (await db.getAll(...[0, 1, 2].map(i => db.collection('sanad_outbox').doc(`${convId}_${inboundId}_${i}`)))).flatMap(d => d.data() ?? []);
  return replies.length > 0 && replies.every(r => ['cancelled', 'denied', 'failed'].includes(r.status))
    && replies.some(r => typeof r.reason === 'string' && (NEVER_LEFT.has(r.reason) || r.reason.includes('cap_reached')));
}

/** Gateway tick: customers in Sanad's own chats who are still waiting for an answer. Bounded, leased, once per message. */
export async function answerWaitingCustomers(deps: Omit<GatewayActionDeps, 'runtimeFresh' | 'authorize'>, opts: {
  nowMs: number; sessions: ReadonlySet<string>; budgetMs?: number;
}): Promise<number> {
  const { db } = deps, runtime = await readSanadRuntimeFresh(deps.env, db);
  if (!runtime.enabled || runtime.killed || runtime.dryRun || !opts.sessions.size) return 0;
  const hour = Number(cairoHour.format(new Date(opts.nowMs))), night = hour < 8;
  const ref = db.doc('sanad_digest_runs/waiting_customers'), token = randomUUID(), started = Date.now();
  let handled = 0;
  try {
    const pass = await db.runTransaction(async tx => {
      const old = (await tx.get(ref)).data();
      if ((old?.untilMs ?? 0) > opts.nowMs) return null;
      tx.set(ref, { waitingAfter: old?.waitingAfter ?? null, promisedAfter: old?.promisedAfter ?? null, token, untilMs: opts.nowMs + 90_000 });
      return { waitingAfter: old?.waitingAfter as string | null ?? null, promisedAfter: old?.promisedAfter as string | null ?? null };
    });
    if (!pass) return 0;
    const live = new Set<string>();
    for (const session of opts.sessions) {
      if ((await db.collection(SANAD_GATEWAY_SESSIONS_COLLECTION).doc(session).get()).data()?.mode === 'live') live.add(session);
    }
    // Equality filters + document id use the built-in single-field indexes.
    const owned = db.collection('gateway_conversations').where('sanad.owner', '==', 'sanad');
    const cursors = { ...pass };
    try {
      for (const [cursor, query] of [
        ['waitingAfter', owned.where('lastMessageDirection', '==', 'inbound')],
        // «هحوّلك لزميل من الفريق» and then nobody: the chat came back to Sanad without a word to the customer.
        ['promisedAfter', owned.where('sanad.decidedBy', '==', 'sanad-auto-return').where('lastMessageDirection', '==', 'outbound')],
      ] as [keyof typeof cursors, Query][]) {
        let q = query.orderBy(FieldPath.documentId()).limit(PAGE);
        if (cursors[cursor]) q = q.startAfter(cursors[cursor]);
        const page = await q.get();
        let after = cursors[cursor];
        for (const row of page.docs) {
          if (handled >= PER_PASS || Date.now() - started >= (opts.budgetMs ?? 8000)) break;
          after = row.id;
          const g = row.data(), last = timestampMs(g.lastInboundAt), age = last === null ? -1 : opts.nowMs - last;
          if (!live.has(String(g.channelNumberId ?? '')) || age < MIN_AGE_MS || age > MAX_AGE_MS || (night && age > FRESH_MS)) continue;
          try { if (await answerOne(deps, row.id, g, last!, runtime, opts.nowMs)) handled++; }
          catch { sanadLog.warn('gateway:unanswered', 'chat_deferred'); }
        }
        cursors[cursor] = page.empty || (page.size < PAGE && after === page.docs.at(-1)?.id) ? null : after;
      }
    } finally {
      await db.runTransaction(async tx => {
        if ((await tx.get(ref)).data()?.token === token) tx.update(ref, { ...cursors, untilMs: 0 });
      });
    }
  } catch { sanadLog.error('gateway:unanswered', 'pass_failed'); }
  return handled;
}

async function answerOne(deps: Omit<GatewayActionDeps, 'runtimeFresh' | 'authorize'>, id: string, g: DocumentData, lastInboundAtMs: number,
  runtime: Awaited<ReturnType<typeof readSanadRuntimeFresh>>, nowMs: number): Promise<boolean> {
  const { db } = deps, env = deps.env ?? process.env, s = g.sanad as GatewaySanadField;
  if ((s.waitingHandledAtMs ?? -1) >= lastInboundAtMs || g.optedOut || s.stopped || s.stopRequestedAtMs != null || s.stopInboundAtMs != null
    || s.stage === 'erased' || gatewayErasureActive(s)) return false;
  const promised = g.lastMessageDirection === 'outbound';
  if (promised && (s.handoffOrigin !== 'system' || (s.lastStaffMessageAtMs ?? -1) >= lastInboundAtMs)) return false;
  const convId = s.convId ?? conversationIdFor('gateway', id, env);
  const c = (await conversationRef(db, convId).get()).data() as Conversation | undefined;
  if (c && (c.transport !== 'gateway' || c.gateway?.conversationId !== id || c.state.owner !== 'sanad' || c.state.stoppedAtMs != null
    || erasureActive(c.state, c.purge) || (c.lease && c.lease.untilMs > nowMs))) return false;
  if (await readCustomerKill(db, convId)) return false;
  for (const [collection, statuses] of [[SANAD_GATEWAY_WORK_COLLECTION, ['pending']], ['sanad_outbox', ['queued', 'sending']]] as const) {
    for (const status of statuses) {
      if (!(await db.collection(collection).where('gatewayConversationId', '==', id).where('status', '==', status).limit(1).get()).empty) return false;
    }
  }
  const session = String(g.channelNumberId);
  let ask = false;
  if (promised) {
    const { lastOut } = await customerTail(db, id);
    ask = lastOut?.sentBy === 'sanad-system' && HANDOFF_NOTICES.has(lastOut.content?.text);
  } else {
    const queued = await queueUnansweredMessages(db, { gatewayConversationId: id, convId, session, sanadSeq: s.seq, lastInboundAtMs, nowMs, env });
    if (queued.result !== 'answered') return queued.result === 'queued';
    ask = !!queued.lastInboundId && await replyNeverLeft(db, convId, queued.lastInboundId);
  }
  // Read, and nothing is owed: remember it, so the next passes skip this chat cheaply.
  const ref = db.collection('gateway_conversations').doc(id);
  const claimed = await db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data();
    if (current?.sanad?.owner !== 'sanad' || current.sanad.seq !== s.seq || timestampMs(current.lastInboundAt) !== lastInboundAtMs
      || (current.sanad.waitingHandledAtMs ?? -1) >= lastInboundAtMs) return false;
    tx.update(ref, { 'sanad.waitingHandledAtMs': lastInboundAtMs }); return true;
  });
  if (!claimed || !ask || !c) return false;
  const { numberKey } = gatewayIdentity(id, g);
  try {
    const turn = await (deps.turn ?? runFunnelTurn)({ ...deps, runtime, nowMs }, { transport: 'gateway', chatKey: id, numberKey,
      gateway: { gatewayConversationId: id, session, workId: null, messageDocId: null, storedFileId: null },
      input: { kind: 'prompt_again', atMs: nowMs } });
    if (turn.status === 'ok') return turn.replies.length > 0;
  } catch { sanadLog.warn('gateway:unanswered', 'turn_failed', { convId }); }
  // Nothing was committed (busy chat, provider outage): give the claim back, or this customer is never reached again.
  await db.runTransaction(async tx => {
    if ((await tx.get(ref)).data()?.sanad?.waitingHandledAtMs === lastInboundAtMs) {
      tx.update(ref, { 'sanad.waitingHandledAtMs': s.waitingHandledAtMs ?? FieldValue.delete() });
    }
  });
  return false;
}
