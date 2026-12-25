import { gatewayErasureActive, type GatewaySanadField } from '../gateway/ownership';
import { releaseAutopilotReservations } from '../daily/autopilot';
import { randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { getSanadRuntime, type SanadRuntime } from '../config';
import { readGmailConfig } from '../gmail/config';
import { endGmailForErasure } from '../gmail/oauth';
import { sanadLog } from '../redact';
import type { GatewayTurnContext } from '../gateway/turn';
import type { SanadBlobStore } from '../storage/blob-store';
import { MAX_FILE_BYTES, purgeFile, revokeSubjectFiles, SANAD_FILES_COLLECTION, storeFile } from '../storage/files';
import { classifyFile, prepareInboundFile, wordIsNoReceipt } from './cv-input';
import { upgradeFunnelState, step } from './engine';
import { SANAD_FORWARDS_COLLECTION } from './forwards';
import { conversationIdFor, numberHashFor } from './ids';
import { SANAD_PREVIEWS_COLLECTION } from './preview-claim';
import { purgeOutbox, SUBJECT_PURGE_COLLECTIONS } from './purge';
import { buildFunnelServices, type FunnelServicesContext } from './services';
import { acquireLease, commitTurn, conversationRef, deleteQuery, ensureConversation, hasProcessedInbound,
  releaseLease, renewLease, StaleFunnelLease, SANAD_CONSENTS_COLLECTION, SANAD_FUNNEL_EVENTS_COLLECTION, SANAD_HANDOFFS_COLLECTION,
  validateInboundId, StaleSubscriptionExpiry, StaleSubscriptionActivation, type Conversation, type TranscriptEntry } from './store';
import { type FunnelInput, type FunnelState, type HandoffEvent, type InboundMessage,
  type OutboundReply, type TransportId } from './types';

export interface FunnelTurnRequest {
  transport: TransportId; chatKey: string; numberKey: string; input: FunnelInput; synthetic?: boolean;
  sim?: { staffUid: string; label: string };
  gateway?: GatewayTurnContext;
  /** Internal daily runner only; digest turns resume an existing opaque conversation identity. */
  existingConvId?: string;
}
export interface FunnelTurnDeps {
  db: Firestore; blobStore: SanadBlobStore; env?: Record<string, string | undefined>; nowMs?: number;
  runtime?: SanadRuntime; moderatorActive?: () => Promise<boolean>;
  llm?: FunnelServicesContext['llm']; search?: FunnelServicesContext['search'];
  prepare?: FunnelServicesContext['prepare'];
  renderMaster?: FunnelServicesContext['renderMaster'];
  gate?: FunnelServicesContext['gate'];
  gmail?: FunnelServicesContext['gmail'];
}
export type FunnelTurnResult =
  | { status: 'ok'; convId: string; state: FunnelState; replies: OutboundReply[]; handoff: HandoffEvent | null }
  | { status: 'duplicate' | 'busy'; convId: string } | { status: 'disabled' };

export async function runFunnelTurn(deps: FunnelTurnDeps, req: FunnelTurnRequest): Promise<FunnelTurnResult> {
  const env = deps.env ?? process.env;
  const runtime = deps.runtime ?? await getSanadRuntime(env);
  if (!runtime.enabled) return { status: 'disabled' };
  const nowMs = deps.nowMs ?? Date.now();
  if (req.existingConvId && !['digest', 'digest_delayed', 'summary', 'master_reminder', 'gmail_connected', 'retry_due', 'offer_reminder'].includes(req.input.kind)) throw new Error('Existing identity is daily-only');
  const existing = req.existingConvId ? (await conversationRef(deps.db, req.existingConvId).get()).data() as Conversation | undefined : undefined;
  if (req.existingConvId && (!existing || existing.transport !== req.transport)) throw new Error('Digest conversation missing');
  const convId = req.existingConvId ?? conversationIdFor(req.transport, req.chatKey, env);
  const numberHash = existing?.numberHash ?? numberHashFor(req.numberKey, env);
  const inboundId = req.input.kind === 'inbound' ? req.input.message.id : req.input.kind === 'digest' ? req.input.digestId
    : req.input.kind === 'digest_delayed' ? `${req.input.digestId}:delayed`
    : req.input.kind === 'summary' ? `summary_${req.input.summaryId}`
      : req.input.kind === 'master_reminder' ? `master_${req.input.reminderId}`
      : req.input.kind === 'offer_reminder' ? `offer_${req.input.reminderId}`
      : req.input.kind === 'retry_due' ? `retry_${req.input.retryId}` : null;
  if (inboundId !== null) validateInboundId(inboundId);
  if (!existing) await ensureConversation(deps.db, { convId, transport: req.transport, numberHash, nowMs, synthetic: req.synthetic, sim: req.sim,
    ...(req.gateway ? { gateway: { conversationId: req.gateway.gatewayConversationId, session: req.gateway.session } } : {}) });
  const owner = randomUUID();
  const lease = await acquireLease(deps.db, convId, owner, nowMs);
  if (!lease.ok) return { status: 'busy', convId };
  const wallStarted = Date.now();
  let leaseLost = false, renewing = false;
  const heartbeat = setInterval(async () => {
    if (renewing) return;
    renewing = true;
    try { if (!await renewLease(deps.db, convId, owner, nowMs + Date.now() - wallStarted)) leaseLost = true; }
    catch { leaseLost = true; }
    finally { renewing = false; }
  }, 60_000);
  let result;
  try {
    if (inboundId !== null && await hasProcessedInbound(deps.db, convId, inboundId)) {
      await releaseLease(deps.db, convId, owner); return { status: 'duplicate', convId };
    }
    const stored = lease.doc;
    const state = upgradeFunnelState(stored.state);
    // Read under the lease, right before the engine: a STOP or an erasure saved at the gateway and not processed yet ends the retry before any model work.
    if (req.input.kind === 'retry_due' && req.gateway) {
      const sanad = (await deps.db.collection('gateway_conversations').doc(req.gateway.gatewayConversationId).get()).data()?.sanad as GatewaySanadField | undefined;
      if (gatewayErasureActive(sanad) || sanad?.stopRequestedAtMs != null || sanad?.stopInboundAtMs != null) req.input.blocked = true;
    }
    // Both transports share the engine's outage handling (a provider outage gives the free attempt back and
    // replies FREE_BUSY). The provider ladder already falls through a throwing provider to the next one, so a
    // throw must never abort the turn: that would discard a fallback's good answer and retry it forever.
    result = await step(state, wordIsNoReceipt(req.input, state), buildFunnelServices({ ...deps, transport: req.transport, session: req.gateway?.session, env, nowMs, convId, numberHash,
      turnLeaseOwner: owner, turnId: inboundId ?? `evt${nowMs}`,
      subjectId: stored.subjectId, moderatorActive: deps.moderatorActive ?? (async () =>
        (await conversationRef(deps.db, convId).get()).data()?.sim?.moderatorActive !== false) }));
    // Simulator returns the document directly; gateway delivery is recorded by the dispatcher.
    if (req.transport === 'sim' && result.replies.some(r => r.kind === 'document') && result.state.master?.hash && result.state.master.version) {
      result.state.master.offered = { hash: result.state.master.hash, version: result.state.master.version, sentAtMs: nowMs };
    }
    const transcript: TranscriptEntry[] = [];
    if (req.transport === 'sim') {
      if (req.input.kind === 'inbound') {
        const m = req.input.message;
        transcript.push({ dir: 'in', kind: m.kind, text: m.text.slice(0, 4000), fileId: m.file?.fileId || null, atMs: m.atMs, inboundId });
      }
      result.replies.forEach(reply => transcript.push({ dir: 'out', kind: reply.kind,
        text: reply.kind === 'text' ? reply.text : reply.caption, fileId: reply.kind === 'document' ? reply.fileId : null,
        atMs: nowMs, inboundId }));
      if (result.handoff) transcript.push({ dir: 'note', kind: 'handoff', text: result.handoff.noteAr, fileId: null, atMs: nowMs, inboundId });
    }
    if (leaseLost) throw new StaleFunnelLease();
    const committed = await commitTurn(deps.db, { convId, owner, nowMs, leaseNowMs: nowMs + Date.now() - wallStarted, state: result.state, transcript, inboundId,
      // Control fences compare against WhatsApp's second-precision timestamps: a moderator action's reply is
      // floored to its second, so a STOP sent in that same second still cancels it.
      // A retry answers the message they sent before it: a STOP or an erasure since then cancels its reply too.
      triggerAtMs: req.input.kind === 'inbound' ? req.input.message.atMs
        : Math.min(Math.floor(nowMs / 1000) * 1000, req.input.kind === 'retry_due' ? result.state.lastGenuineInboundMs ?? Infinity : Infinity),
      ...(req.input.kind === 'offer_reminder' ? { dayOnly: true } : {}),
      ...(req.input.kind === 'retry_due' && (!result.state.paid || result.state.expiredAtMs != null) ? { dayOnly: true } : {}),
      consents: result.consents, handoff: result.handoff, events: result.events, rotateSubject: result.erase,
      ...(req.input.kind === 'returned_to_sanad' && req.input.automatic ? { automaticReturnSeq: req.input.gatewaySeq } : {}),
      ...(req.input.kind === 'expired' ? { expiryAtMs: req.input.atMs } : {}),
      ...(req.input.kind === 'activated' ? { activationId: req.input.activationId } : {}),
      ...(req.input.kind === 'digest' ? { digestId: req.input.digestId } : {}),
      ...(req.input.kind === 'digest_delayed' ? { digestDelayedId: req.input.digestId } : {}),
      ...(req.input.kind === 'summary' ? { summaryId: req.input.summaryId } : {}),
      ...(req.input.kind === 'master_reminder' ? { masterReminder: req.input, reminderEnv: env } : {}),
      replies: result.replies, ...(result.asks ? { asks: result.asks } : {}), ...(req.gateway ? { gateway: req.gateway } : {}) });
    if ((req.input.kind === 'master_reminder' || req.input.kind === 'digest_delayed') && !committed) result.replies = [];
  } catch (error) {
    try { await releaseLease(deps.db, convId, owner); }
    catch { sanadLog.error('funnel', 'lease release failed', { convId }); }
    if (error instanceof StaleSubscriptionExpiry || error instanceof StaleSubscriptionActivation) return { status: 'busy', convId };
    throw error;
  } finally { clearInterval(heartbeat); }
  if (result.events.some(e => e.name === 'autopilot_off')) {
    await releaseAutopilotReservations(deps.db, convId, nowMs);
  }
  if (result.erase) {
    try { await revokeSubjectFiles(deps.db, lease.doc.subjectId, 'erasure'); }
    catch { sanadLog.error('funnel', 'subject revocation failed', { convId, subjectId: lease.doc.subjectId }); }
    // K4 (DECISIONS #71): Gmail access ends at the request, not at the 30-day purge, which retries a failure.
    try {
      await endGmailForErasure(deps.db, convId, [lease.doc.subjectId],
        { config: deps.gmail !== undefined ? deps.gmail : readGmailConfig(env), nowMs });
    } catch { sanadLog.error('funnel', 'gmail revoke at erasure failed; the purge retries', { convId }); }
  }
  for (const fileId of result.purgeFileIds) {
    try { await purgeFile({ db: deps.db, store: deps.blobStore }, fileId); }
    catch { sanadLog.error('funnel', 'file purge failed', { convId, fileId }); }
  }
  return { status: 'ok', convId, state: result.state, replies: result.replies, handoff: result.handoff };
}

export async function storeInboundFile(deps: Pick<FunnelTurnDeps, 'db' | 'blobStore'>, input: {
  convId: string; subjectId: string; bytes: Uint8Array; mimeType: string;
}): Promise<Pick<InboundMessage, 'kind' | 'file'>> {
  const kind = classifyFile(input.mimeType);
  if (kind === 'file' || kind === 'other') return { kind, file: null };
  if (input.bytes.byteLength > MAX_FILE_BYTES) return { kind,
    file: { fileId: '', mimeType: input.mimeType, bytes: input.bytes.byteLength } };
  const stored = await storeFile({ db: deps.db, store: deps.blobStore }, { kind: kind === 'voice' ? 'voice' : 'cv',
    subjectKey: input.subjectId, bytes: input.bytes, contentType: input.mimeType });
  if (stored.error) throw new Error(stored.error);
  const { kind: preparedKind, ...details } = await prepareInboundFile(input);
  return { kind: preparedKind, file: { fileId: stored.fileId, mimeType: input.mimeType, bytes: input.bytes.byteLength, ...details } };
}

export async function resetSimConversation(db: Firestore, blobStore: SanadBlobStore, convId: string): Promise<void> {
  const ref = conversationRef(db, convId);
  const existing = (await ref.get()).data() as Conversation | undefined;
  if (!existing || existing.transport !== 'sim') throw new Error('Not a simulator conversation');
  const owner = randomUUID();
  const lease = await acquireLease(db, convId, owner, Date.now());
  if (!lease.ok) throw new Error('Simulator conversation busy');
  try {
    const subjects = [...new Set([lease.doc.subjectId, ...lease.doc.revokedSubjects])];
    for (const subjectId of subjects) {
      await revokeSubjectFiles(db, subjectId, 'sim_reset');
      const files = await db.collection(SANAD_FILES_COLLECTION).where('subjectKey', '==', subjectId).get();
      for (const file of files.docs) await purgeFile({ db, store: blobStore }, file.id);
      // Keep revoked subject barriers and purged file proofs; reset removes all conversation data.
    }
    await endGmailForErasure(db, convId, subjects, { config: readGmailConfig(), nowMs: Date.now() });
    await purgeOutbox(db, convId);
    await deleteQuery(db, ref.collection('inbound'));
    await deleteQuery(db, ref.collection('messages'));
    await db.collection('sanad_subscriptions').doc(convId).delete();
    await db.collection('sanad_waitlist').doc(convId).delete();
    await db.collection('sanad_cv_masters').doc(convId).delete();
    await db.collection('sanad_status_link_heads').doc(convId).delete();
    for (const collection of SUBJECT_PURGE_COLLECTIONS) {
      await deleteQuery(db, db.collection(collection).where('convId', '==', convId));
    }
    await deleteQuery(db, db.collection('sanad_activations').where('convId', '==', convId));
    await db.collection(SANAD_PREVIEWS_COLLECTION).doc(lease.doc.numberHash).delete();
    for (const collection of [SANAD_HANDOFFS_COLLECTION, SANAD_CONSENTS_COLLECTION, SANAD_FUNNEL_EVENTS_COLLECTION, SANAD_FORWARDS_COLLECTION]) {
      await deleteQuery(db, db.collection(collection).where('convId', '==', convId));
    }
    await db.runTransaction(async tx => {
      if ((await tx.get(ref)).data()?.lease?.owner !== owner) throw new Error('Simulator reset lease lost');
      tx.delete(ref);
    });
  } finally { await releaseLease(db, convId, owner); }
}
