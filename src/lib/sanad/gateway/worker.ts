import { FieldValue, Timestamp, type DocumentReference, type Firestore } from 'firebase-admin/firestore';
import { getSanadRuntime } from '../config';
import { conversationIdFor, numberHashFor } from '../funnel/ids';
import { isErasureRequest, isStopRequest, gmailDisconnectRequest } from '../funnel/grammar';
import { gmailCommandReply } from '../gmail/commands';
import { runFunnelTurn, storeInboundFile, type FunnelTurnDeps } from '../funnel/runner';
import { conversationRef, ensureConversation, type Conversation } from '../funnel/store';
import { SANAD_FORWARDS_COLLECTION } from '../funnel/forwards';
import type { InboundFile } from '../funnel/types';
import { sanadLog } from '../redact';
import { purgeFile } from '../storage/files';
import { parseGatewaySessions } from './config';
import { gatewayIdentity } from './identity';
import { flipToHuman, type GatewaySanadField } from './ownership';
import { joinsNext } from './pieces';
import { SANAD_GATEWAY_WORK_COLLECTION, type GatewayWorkItem } from './work';

export interface GatewayWorkerDeps extends Omit<FunnelTurnDeps, 'nowMs' | 'moderatorActive'> {
  db: Firestore;
  nowMs?: () => number;
  fetchMedia(input: { session: string; providerMessageId: string; mimeType: string | null;
    fileName: string | null; maxBytes: number }): Promise<Uint8Array | null>;
  moderatorActive(brandId: string): Promise<boolean>;
}

/** Someone who keeps writing is answered after this long, in the middle of it if need be. */
const STILL_WRITING_MS = 12_000;
/** Durable work and the runner's fenced turn lease make repeated and overlapping invocations safe. */
export async function processGatewayConversation(deps: GatewayWorkerDeps, gatewayConversationId: string,
  opts?: { debounceMs?: number }): Promise<void> {
  // A message that arrives during a turn finds the conversation leased, so its own worker gives up: the one that held it reads it next, or it waited
  // for the next tick (up to two minutes).
  const seen = new Set<string>(), quietMs = opts?.debounceMs ?? 0;
  for (let waitMs = quietMs; await readPending(deps, gatewayConversationId, seen, quietMs, waitMs); waitMs = 0);
}
/** True when messages were read, so there may be newer ones. `seen`: nothing is tried twice in one run. */
async function readPending(deps: GatewayWorkerDeps, gatewayConversationId: string, seen: Set<string>, quietMs: number, waitMs: number): Promise<boolean> {
  const env = deps.env ?? process.env;
  const sessions = parseGatewaySessions(env);
  if (!sessions.size) return false;
  const runtime = deps.runtime ?? await getSanadRuntime(env);
  if (!runtime.enabled) return false;
  if (waitMs) await new Promise(resolve => setTimeout(resolve, waitMs));
  const now = deps.nowMs ?? Date.now;
  const pending = await deps.db.collection(SANAD_GATEWAY_WORK_COLLECTION)
    .where('gatewayConversationId', '==', gatewayConversationId).where('status', '==', 'pending').limit(100).get();
  const items = pending.docs.sort((a, b) => (a.data().seq ?? 0) - (b.data().seq ?? 0)
    || a.data().atMs - b.data().atMs
    || String(a.data().inboundId).localeCompare(String(b.data().inboundId)));
  const session = items[0]?.data().session as string | undefined;
  if (!session || !sessions.has(session) || items.every(item => seen.has(item.id))) return false;
  // The newest message's own worker wakes up after its own silence and reads all of them together. A STOP waits for nobody.
  if (quietMs && !items.some(item => item.data().control)) {
    const saved = items.map(item => Number(item.data().createdAtMs) || 0), at = now();
    if (at - Math.max(...saved) < quietMs - 250 && at - Math.min(...saved) < STILL_WRITING_MS) return false;
  }
  items.forEach(item => seen.add(item.id));
  const mode = (await deps.db.collection('sanad_gateway_sessions').doc(session).get()).data()?.mode;
  const controlsOnly = mode !== 'transfer_only' && mode !== 'live';
  const gatewayRef = deps.db.collection('gateway_conversations').doc(gatewayConversationId);
  const convId = conversationIdFor('gateway', gatewayConversationId, env);
  // Share the stale-work takeover path with exhausted retries. All reads precede writes.
  async function failOrExpire(workRef: DocumentReference, control: boolean | undefined, atMs: number, lastError?: string) {
    const missingGatewayAlert = await deps.db.runTransaction(async tx => {
      const work = (await tx.get(workRef)).data() as GatewayWorkItem | undefined;
      if (work?.status !== 'pending' || (work.nextAttemptAt ?? 0) > atMs) return false;
      const attempts = work.attempts + (lastError === undefined ? 0 : 1);
      const terminal = lastError === undefined || (control === false && attempts >= 5);
      const progress = { attempts, updatedAtMs: atMs, ...(lastError === undefined ? {} : { lastError }) };
      if (!terminal) {
        const delays = [30_000, 120_000, 600_000, 1_800_000];
        tx.update(workRef, { ...progress, nextAttemptAt: atMs + delays[Math.min(attempts - 1, delays.length - 1)] });
        return false;
      }
      const noteRef = gatewayRef.collection('notes').doc(`sanad_worker_${workRef.id}`);
      const [gateway, queued, note] = await Promise.all([tx.get(gatewayRef), tx.get(deps.db.collection('sanad_outbox')
        .where('gatewayConversationId', '==', gatewayConversationId).where('status', '==', 'queued')), tx.get(noteRef)]);
      const reason = lastError === undefined ? 'send_denied' : 'worker_failed';
      const sanad = gateway.data()?.sanad as GatewaySanadField | undefined;
      tx.update(workRef, { ...progress, status: 'skipped', reason: lastError === undefined ? 'stale' : reason,
        nextAttemptAt: FieldValue.delete() });
      if (sanad?.owner === 'sanad') tx.set(gatewayRef, { sanad: flipToHuman(sanad,
        { reason, decidedBy: 'sanad', nowMs: atMs }) }, { merge: true });
      for (const reply of queued.docs) tx.update(reply.ref, { status: 'cancelled', reason, lease: null });
      // Use the same staff note/escalation channel as the gateway handoff router.
      if (lastError !== undefined && gateway.exists) {
        if (!note.exists) tx.create(noteRef, { text: 'سند محتاج مساعدة الفريق: معالجة الرسالة فشلت بعد ٥ محاولات.',
          createdBy: 'sanad-system', createdByName: 'سند', createdAt: Timestamp.fromMillis(atMs), isPinned: false });
        tx.set(gatewayRef, { escalated: true, escalatedAt: Timestamp.fromMillis(atMs),
          escalationReason: 'sanad:worker_failed' }, { merge: true });
      }
      return lastError !== undefined && !gateway.exists;
    });
    if (missingGatewayAlert) sanadLog.warn('gateway-worker', 'worker failed; staff handoff required; gateway missing',
      { convId, workId: workRef.id });
  }
  let ordinaryBlocked = false;
  // Pieces of one request sent as separate messages, waiting for the last piece to answer them all.
  let pieces: { workId: string; inboundId: string; text: string }[] = [];
  for (const [index, workDoc] of items.entries()) {
    const item = workDoc.data() as GatewayWorkItem;
    const before = pieces;
    pieces = [];
    if (!sessions.has(item.session)) return false;
    let file: InboundFile | null = null;
    let uploadFileId: string | null = null;
    let committed = false;
    let control: boolean | undefined = item.control === undefined ? undefined : item.control !== null;
    try {
      const pickedAtMs = now();
      // Check pending again: another worker may have committed since the bounded query.
      const fresh = await workDoc.ref.get();
      if (fresh.data()?.status !== 'pending') continue;
      const current = fresh.data() as GatewayWorkItem;
      control = current.control === undefined ? undefined : current.control !== null;
      if ((current.nextAttemptAt ?? 0) > pickedAtMs) { ordinaryBlocked = true; continue; }
      if (controlsOnly && control === false) continue;
      if (ordinaryBlocked && control === false) continue;
      const gateway = await gatewayRef.get();
      const sanad = gateway.data()?.sanad as GatewaySanadField | undefined;
      // The input sequence when both sides carry one (exact order, even within one WhatsApp second); otherwise
      // strictly older by time. Apply the fence before stale expiry, without requiring ordinary message input.
      const preErasure = sanad?.erasureInputSeq !== undefined && typeof item.seq === 'number'
        ? item.seq < sanad.erasureInputSeq
        : sanad?.erasureInboundAtMs !== undefined && item.atMs < sanad.erasureInboundAtMs;
      if (preErasure && control === false) {
        await deps.db.runTransaction(async tx => {
          if ((await tx.get(workDoc.ref)).data()?.status === 'pending') tx.update(workDoc.ref,
            { status: 'skipped', reason: 'erased', updatedAtMs: pickedAtMs });
        });
        continue;
      }
      if (control === false && !current.replay && pickedAtMs - item.atMs > 6 * 60 * 60 * 1000) {
        await failOrExpire(workDoc.ref, false, pickedAtMs); continue;
      }
      const message = await deps.db.collection('gateway_messages').doc(item.messageDocId).get();
      if (!message.exists) throw new Error('GatewayInputMissing');
      const m = message.data()!;
      const text = m.content?.text || m.content?.caption || '';
      const erasure = current.control === 'erasure' || isErasureRequest(text);
      const disconnect = gmailDisconnectRequest(text);
      control = erasure || isStopRequest(text) || disconnect;
      if (controlsOnly && !control) continue;
      if (ordinaryBlocked && !control) continue;
      // Legacy work needs classification; silently handled disconnects still withdraw consent below.
      if (!erasure && preErasure && !(disconnect && (controlsOnly || sanad?.owner !== 'sanad'))) {
        await deps.db.runTransaction(async tx => {
          if ((await tx.get(workDoc.ref)).data()?.status === 'pending') tx.update(workDoc.ref,
            { status: 'skipped', reason: 'erased', updatedAtMs: pickedAtMs });
        });
        continue;
      }
      // Legacy work has no persisted control kind; classify it before expiring it.
      if (!control && !current.replay && pickedAtMs - item.atMs > 6 * 60 * 60 * 1000) {
        await failOrExpire(workDoc.ref, false, pickedAtMs); continue;
      }
      if (!gateway.exists) throw new Error('GatewayConversationMissing');
      const g = gateway.data()!;
      const next = items[index + 1];
      if (!control && next && sanad?.owner === 'sanad' && next.data().kind === 'text') {
        const [work, following] = await deps.db.getAll(next.ref, deps.db.collection('gateway_messages').doc(next.data().messageDocId));
        const nextWork = work.data() as GatewayWorkItem | undefined;
        if (nextWork?.status === 'pending' && (nextWork.nextAttemptAt ?? 0) <= pickedAtMs
          && joinsNext(sanad.stage, current, text, nextWork, following.data()?.content?.text ?? '')) {
          pieces = [...before, { workId: workDoc.id, inboundId: item.inboundId, text }];
          continue;
        }
      }
      const { phone, lid, numberKey } = gatewayIdentity(gatewayConversationId, g);
      const turnDeps = { ...deps, env, runtime, nowMs: pickedAtMs,
        moderatorActive: () => deps.moderatorActive(String(g.brandId ?? 'unknown')) };
      const gatewayContext = { gatewayConversationId, session: item.session, workId: null,
        messageDocId: null, storedFileId: null };
      if (disconnect && (controlsOnly || sanad?.owner !== 'sanad')) {
        // Consent withdrawal survives routing/ownership changes; the moderator's chat stays silent.
        await gmailCommandReply(deps.db, convId, 'disconnect', { nowMs: pickedAtMs, env,
          ...(deps.gmail !== undefined ? { config: deps.gmail } : {}) });
        await deps.db.runTransaction(async tx => {
          if ((await tx.get(workDoc.ref)).data()?.status === 'pending') tx.update(workDoc.ref,
            { status: 'done', doneAtMs: pickedAtMs, updatedAtMs: pickedAtMs });
        });
        continue;
      }
      let ownershipSynced = false;
      if (sanad?.owner === 'human') {
        const existing = (await conversationRef(deps.db, convId).get()).data() as Conversation | undefined;
        if (existing?.state.owner === 'sanad') {
          const sync = await runFunnelTurn(turnDeps, { transport: 'gateway', chatKey: gatewayConversationId, numberKey,
            input: { kind: 'human_took_over', by: sanad.decidedBy, atMs: sanad.sinceMs }, gateway: gatewayContext });
          if (sync.status !== 'ok') return false;
          ownershipSynced = true;
        }
      }
      if (!phone && !lid) throw new Error('GatewayIdentityMissing');
      const stored = await ensureConversation(deps.db, { convId, transport: 'gateway', numberHash: numberHashFor(numberKey, env),
        nowMs: pickedAtMs, gateway: { conversationId: gatewayConversationId, session: item.session } });
      if (!ownershipSynced && sanad?.owner === 'human' && stored.state.owner === 'sanad') {
        const sync = await runFunnelTurn(turnDeps, { transport: 'gateway', chatKey: gatewayConversationId, numberKey,
          input: { kind: 'human_took_over', by: sanad.decidedBy, atMs: sanad.sinceMs }, gateway: gatewayContext });
        if (sync.status !== 'ok') return false;
      }
      if (!control && ['pdf', 'image', 'voice'].includes(item.kind)) {
        const bytes = await deps.fetchMedia({ session: item.session, providerMessageId: m.providerMessageId,
          mimeType: m.content?.mimeType ?? null, fileName: m.content?.fileName ?? null, maxBytes: 10 * 1024 * 1024 });
        if (!bytes && (fresh.data()?.attempts ?? 0) < 3) {
          const error = new Error('MediaUnavailable'); error.name = 'MediaUnavailable'; throw error;
        }
        if (bytes) {
          // Track the allocated file even if storage/metadata completion throws before returning it.
          const upload = await storeInboundFile({ db: deps.db, blobStore: {
            put: async (key, data, contentType) => {
              uploadFileId = key.split('/').at(-1)!;
              await deps.blobStore.put(key, data, contentType);
            },
            get: key => deps.blobStore.get(key), delete: key => deps.blobStore.delete(key),
          } }, { convId, subjectId: stored.subjectId, bytes,
            mimeType: m.content?.mimeType ?? 'application/octet-stream' });
          file = upload.file;
        }
      }
      const result = await runFunnelTurn(turnDeps, { transport: 'gateway', chatKey: gatewayConversationId, numberKey,
        input: { kind: 'inbound', adLead: false, searchWithdrawal: current.control === 'erasure',
          erasureSaved: erasure && typeof item.seq === 'number' && item.seq <= (sanad?.erasureInputSeq ?? 0),
          message: { id: item.inboundId, atMs: item.atMs, kind: item.kind,
          text: [...before.map(p => p.text), text].join('\n'), file, ...(sanad?.lastConfirmedAtMs !== undefined ? { lastShownAtMs: sanad.lastConfirmedAtMs } : {}), ...(m.content?.mimeType ? { mimeType: String(m.content.mimeType) } : {}), ...(item.quotedRef ? { quotedRef: item.quotedRef } : {}) } },
        gateway: { ...gatewayContext, workId: workDoc.id, messageDocId: item.messageDocId,
          // A file that came while the staff hold the chat keeps the copy they can open (`persistHandoffMedia`).
          storedFileId: m.sanadHandoffMedia ? null : file?.fileId || null,
          ...(before.length ? { merged: before.map(({ workId, inboundId }) => ({ workId, inboundId })) } : {}) } });
      committed = result.status === 'ok';
      if (result.status === 'duplicate') await deps.db.runTransaction(async tx => {
        if ((await tx.get(workDoc.ref)).data()?.status === 'pending') tx.update(workDoc.ref,
          { status: 'done', doneAtMs: now(), updatedAtMs: now() });
      });
      else if (result.status !== 'ok') return false;
    } catch (error) {
      const lastError = error instanceof Error ? error.name : 'UnknownError';
      sanadLog.error('gateway-worker', 'turn failed', { lastError });
      try {
        await failOrExpire(workDoc.ref, control, now(), lastError);
      } catch { sanadLog.error('gateway-worker', 'failure progress write failed'); }
      return false;
    } finally {
      const unusedFileId = file?.fileId || uploadFileId;
      if (!committed && unusedFileId) {
        try {
          // A forward or an ambiguously successful commit may already own this exact upload.
          const [forward, message, conversation] = await Promise.all([
            deps.db.collection(SANAD_FORWARDS_COLLECTION).doc(`${convId}_${item.inboundId}`).get(),
            deps.db.collection('gateway_messages').doc(item.messageDocId).get(), conversationRef(deps.db, convId).get(),
          ]);
          const state = (conversation.data() as Conversation | undefined)?.state;
          if (forward.data()?.fileId !== unusedFileId && message.data()?.sanadFileId !== unusedFileId
            && !state?.cvParts.some(part => part.fileId === unusedFileId)
            && !state?.cvSource?.some(part => part.fileId === unusedFileId)) {
            await purgeFile({ db: deps.db, store: deps.blobStore }, unusedFileId);
          }
        } catch { sanadLog.error('gateway-worker', 'unused upload cleanup failed', { fileId: unusedFileId }); }
      }
    }
  }
  return true;
}
