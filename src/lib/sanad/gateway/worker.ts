import { FieldValue, type Firestore } from 'firebase-admin/firestore';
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
import { SANAD_GATEWAY_WORK_COLLECTION, type GatewayWorkItem } from './work';

export interface GatewayWorkerDeps extends Omit<FunnelTurnDeps, 'nowMs' | 'moderatorActive'> {
  db: Firestore;
  nowMs?: () => number;
  fetchMedia(input: { session: string; providerMessageId: string; mimeType: string | null;
    fileName: string | null; maxBytes: number }): Promise<Uint8Array | null>;
  moderatorActive(brandId: string): Promise<boolean>;
}

/** Durable work and the runner's fenced turn lease make repeated and overlapping invocations safe. */
export async function processGatewayConversation(deps: GatewayWorkerDeps, gatewayConversationId: string,
  opts?: { debounceMs?: number }): Promise<void> {
  const env = deps.env ?? process.env;
  const sessions = parseGatewaySessions(env);
  if (!sessions.size) return;
  const runtime = deps.runtime ?? await getSanadRuntime(env);
  if (!runtime.enabled) return;
  if (opts?.debounceMs) await new Promise(resolve => setTimeout(resolve, opts.debounceMs));
  const now = deps.nowMs ?? Date.now;
  const pending = await deps.db.collection(SANAD_GATEWAY_WORK_COLLECTION)
    .where('gatewayConversationId', '==', gatewayConversationId).where('status', '==', 'pending').limit(100).get();
  const items = pending.docs.sort((a, b) => (a.data().seq ?? 0) - (b.data().seq ?? 0)
    || a.data().atMs - b.data().atMs
    || String(a.data().inboundId).localeCompare(String(b.data().inboundId)));
  const session = items[0]?.data().session as string | undefined;
  if (!session || !sessions.has(session)) return;
  const mode = (await deps.db.collection('sanad_gateway_sessions').doc(session).get()).data()?.mode;
  const controlsOnly = mode !== 'transfer_only' && mode !== 'live';
  const gatewayRef = deps.db.collection('gateway_conversations').doc(gatewayConversationId);
  const convId = conversationIdFor('gateway', gatewayConversationId, env);
  for (const workDoc of items) {
    const item = workDoc.data() as GatewayWorkItem;
    if (!sessions.has(item.session)) return;
    let file: InboundFile | null = null;
    let uploadFileId: string | null = null;
    let committed = false;
    try {
      const pickedAtMs = now();
      // Check pending again: another worker may have committed since the bounded query.
      const fresh = await workDoc.ref.get();
      if (fresh.data()?.status !== 'pending') continue;
      const message = await deps.db.collection('gateway_messages').doc(item.messageDocId).get();
      if (!message.exists) throw new Error('GatewayInputMissing');
      const m = message.data()!;
      const text = m.content?.text || m.content?.caption || '';
      const erasure = isErasureRequest(text);
      const disconnect = gmailDisconnectRequest(text);
      const control = erasure || isStopRequest(text) || disconnect;
      if (controlsOnly && !control) continue;
      const gateway = await gatewayRef.get();
      if (!gateway.exists) throw new Error('GatewayConversationMissing');
      const g = gateway.data()!;
      const { phone, lid, numberKey } = gatewayIdentity(gatewayConversationId, g);
      const turnDeps = { ...deps, env, runtime, nowMs: pickedAtMs,
        moderatorActive: () => deps.moderatorActive(String(g.brandId ?? 'unknown')) };
      const gatewayContext = { gatewayConversationId, session: item.session, workId: null,
        messageDocId: null, storedFileId: null };
      const sanad = g.sanad as GatewaySanadField | undefined;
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
      // The input sequence when both sides carry one (exact order, even within one WhatsApp second); otherwise
      // strictly older by time.
      const preErasure = sanad?.erasureInputSeq !== undefined && typeof item.seq === 'number'
        ? item.seq < sanad.erasureInputSeq
        : sanad?.erasureInboundAtMs !== undefined && item.atMs < sanad.erasureInboundAtMs;
      if (!erasure && preErasure) {
        await deps.db.runTransaction(async tx => {
          if ((await tx.get(workDoc.ref)).data()?.status === 'pending') tx.update(workDoc.ref,
            { status: 'skipped', reason: 'erased', updatedAtMs: pickedAtMs });
        });
        continue;
      }
      let ownershipSynced = false;
      if (sanad?.owner === 'human') {
        const existing = (await conversationRef(deps.db, convId).get()).data() as Conversation | undefined;
        if (existing?.state.owner === 'sanad') {
          const sync = await runFunnelTurn(turnDeps, { transport: 'gateway', chatKey: gatewayConversationId, numberKey,
            input: { kind: 'human_took_over', by: sanad.decidedBy, atMs: sanad.sinceMs }, gateway: gatewayContext });
          if (sync.status !== 'ok') return;
          ownershipSynced = true;
        }
      }
      if (!control && pickedAtMs - item.atMs > 6 * 60 * 60 * 1000) {
        await deps.db.runTransaction(async tx => {
          const [work, gateway] = await Promise.all([tx.get(workDoc.ref), tx.get(gatewayRef)]);
          if (work.data()?.status !== 'pending') return;
          if (!gateway.exists) throw new Error('GatewayConversationMissing');
          const sanad = gateway.data()?.sanad as GatewaySanadField | undefined;
          tx.update(workDoc.ref, { status: 'skipped', reason: 'stale', updatedAtMs: pickedAtMs });
          if (sanad?.owner === 'sanad') tx.set(gatewayRef, { sanad: flipToHuman(sanad,
            { reason: 'send_denied', decidedBy: 'sanad', nowMs: pickedAtMs }) }, { merge: true });
        });
        continue;
      }
      if (!phone && !lid) throw new Error('GatewayIdentityMissing');
      const stored = await ensureConversation(deps.db, { convId, transport: 'gateway', numberHash: numberHashFor(numberKey, env),
        nowMs: pickedAtMs, gateway: { conversationId: gatewayConversationId, session: item.session } });
      if (!ownershipSynced && sanad?.owner === 'human' && stored.state.owner === 'sanad') {
        const sync = await runFunnelTurn(turnDeps, { transport: 'gateway', chatKey: gatewayConversationId, numberKey,
          input: { kind: 'human_took_over', by: sanad.decidedBy, atMs: sanad.sinceMs }, gateway: gatewayContext });
        if (sync.status !== 'ok') return;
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
        input: { kind: 'inbound', adLead: false, message: { id: item.inboundId, atMs: item.atMs, kind: item.kind,
          text, file, ...(item.quotedRef ? { quotedRef: item.quotedRef } : {}) } },
        gateway: { ...gatewayContext, workId: workDoc.id, messageDocId: item.messageDocId, storedFileId: file?.fileId || null } });
      committed = result.status === 'ok';
      if (result.status === 'duplicate') await deps.db.runTransaction(async tx => {
        if ((await tx.get(workDoc.ref)).data()?.status === 'pending') tx.update(workDoc.ref,
          { status: 'done', doneAtMs: now(), updatedAtMs: now() });
      });
      else if (result.status !== 'ok') return;
    } catch (error) {
      const lastError = error instanceof Error ? error.name : 'UnknownError';
      sanadLog.error('gateway-worker', 'turn failed', { lastError });
      try {
        await deps.db.runTransaction(async tx => {
          if ((await tx.get(workDoc.ref)).data()?.status === 'pending') tx.update(workDoc.ref,
            { attempts: FieldValue.increment(1), lastError, updatedAtMs: now() });
        });
      } catch { sanadLog.error('gateway-worker', 'failure progress write failed'); }
      return;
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
}
