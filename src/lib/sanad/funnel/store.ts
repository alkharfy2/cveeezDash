import { autopilotSupplyAvailable } from '../daily/autopilot-supply';
import { erasureActive } from './erasure';
import { gatewayErasureActive } from '../gateway/ownership';
import { createHash } from 'node:crypto';
import { FieldValue, Timestamp, type Firestore, type DocumentReference, type Query, type Transaction } from 'firebase-admin/firestore';
import { normalizePhoneForConversationId } from '../../gateway/normalize';
import type { OpenAsk } from './open-ask';
import { questionDispatchPatch, resentQuestion, noticeCovers, noticePatch } from './question-dispatch';
import { initialFunnelState } from './engine';
import { SANAD_PREVIEWS_COLLECTION } from './preview-claim';
import * as copy from './copy';
import { OAUTH } from '../gmail/oauth';
import { newSubjectId } from './ids';
import { SANAD_FILE_SUBJECTS_COLLECTION } from '../storage/files';
import type { GatewayTurnContext } from '../gateway/turn';
import { flipToHuman, listHold, type GatewaySanadField } from '../gateway/ownership';
import { SANAD_GATEWAY_WORK_COLLECTION } from '../gateway/work';
import type { ConsentRecord, FunnelEvent, FunnelState, HandoffEvent, InterviewQuestionId, OutboundReply, TransportId } from './types';
import { digestSkipReason, digestSubjectAvailable, type BounceClarify } from '../daily/store';
import type { Digest } from '../daily/types';
import { recordDigestDelivery } from '../daily/delivery';
import type { Summary } from '../daily/types';
import { summaryHasContent } from '../daily/summary-store';
import { readDailyConfig } from '../daily/config';
import { businessYmd } from '@/lib/tz';
import { cardTextAr } from './profile';
import { cairoAt } from '../alloc/config';
import { storedMasterDoc } from '../cv/store';
import { MASTER_REMINDERS, MASTER_REMINDER_MAX_PER_HASH, MASTER_REMINDER_VERSIONS, masterReminderCurrent, masterReminderId } from '../daily/master-reminder-store';
import { resolveSanadRuntime } from '../config';
import { customerKillState, readCustomerKill } from '../safety/kill';
import { dogfoodMode, isDogfoodConversation } from '../dogfood';

export const SANAD_CONVERSATIONS_COLLECTION = 'sanad_conversations';
export const SANAD_CONSENTS_COLLECTION = 'sanad_consents';
export const SANAD_HANDOFFS_COLLECTION = 'sanad_handoffs';
export const SANAD_FUNNEL_EVENTS_COLLECTION = 'sanad_funnel_events';
export interface Conversation {
  gmailConnectNoticeAtMs?: number;
  gmailDisconnectPending?: boolean;
  transport: TransportId; numberHash: string; subjectId: string; revokedSubjects: string[];
  state: FunnelState; lease: { owner: string; untilMs: number } | null; seq: number;
  createdAtMs: number; updatedAtMs: number; purge: { dueAtMs: number; reason: 'erasure' } | null;
  sim?: { staffUid: string; label: string; moderatorActive: boolean };
  gateway?: { conversationId: string; session: string };
  bounceClarify?: BounceClarify | null;
}
/** Legacy documents omit nullable controls. Normalize on read, without mutating snapshots. */
export function storedConversation(data: unknown): Conversation | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const doc = data as Conversation;
  return { ...doc, purge: doc.purge ?? null, state: { ...doc.state,
    erasureRequestedAtMs: doc.state.erasureRequestedAtMs ?? null,
    stoppedAtMs: doc.state.stoppedAtMs ?? null, pendingControl: doc.state.pendingControl ?? null } };
}
export interface TranscriptEntry {
  dir: 'in' | 'out' | 'note'; kind: string; text: string; fileId: string | null; atMs: number; inboundId: string | null;
}
export type TranscriptMessage = TranscriptEntry & { seq: number };
export class StaleFunnelLease extends Error {
  constructor() { super('StaleFunnelLease'); this.name = 'StaleFunnelLease'; }
}
export class StaleSubscriptionExpiry extends Error {
  constructor() { super('StaleSubscriptionExpiry'); this.name = 'StaleSubscriptionExpiry'; }
}
export class StaleSubscriptionActivation extends Error {
  constructor() { super('StaleSubscriptionActivation'); this.name = 'StaleSubscriptionActivation'; }
}
export function validateInboundId(id: string): void {
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) throw new Error('Invalid Sanad inbound id');
}
export function conversationRef(db: Firestore, convId: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(convId)) throw new Error('Invalid Sanad conversation id');
  return db.collection(SANAD_CONVERSATIONS_COLLECTION).doc(convId);
}
export function initialConversation(input: {
  convId: string; transport: TransportId; numberHash: string; nowMs: number; synthetic?: boolean;
  sim?: { staffUid: string; label: string };
  gateway?: { conversationId: string; session: string };
  style?: FunnelState['style']; reads?: FunnelState['reads'];
}): Conversation {
  return {
    transport: input.transport, numberHash: input.numberHash, subjectId: newSubjectId(), revokedSubjects: [],
    state: initialFunnelState({ nowMs: input.nowMs, synthetic: input.synthetic, style: input.style, reads: input.reads }), lease: null, seq: 0,
    createdAtMs: input.nowMs, updatedAtMs: input.nowMs, purge: null,
    ...(input.transport === 'sim' && input.sim ? { sim: { ...input.sim, moderatorActive: true } } : {}),
    ...(input.gateway ? { gateway: input.gateway } : {}),
  };
}
/** `{ share: 0.5, reads: true }`: the part of the new customers who get the guided chat (#171), and whether a model reads what the new ones write (#176).
 * Missing: nobody, and no style recorded. */
export const SANAD_CHAT_CONFIG_DOC = 'sanad_config/chat';
/** Drawn from the conversation's own id, so a retry of the first message lands on the same side. */
export function chatStyle(convId: string, share: unknown): FunnelState['style'] {
  if (typeof share !== 'number' || !(share >= 0 && share <= 1)) return undefined;
  return createHash('sha256').update(`chat-style:${convId}`).digest().readUInt32BE(0) / 2 ** 32 < share ? 'guided' : 'classic';
}
/** Every path that opens a customer's conversation draws here, or that customer has no style: the first message opens it at the gateway, before the funnel. */
export async function drawChat(db: Firestore, tx: Transaction, convId: string): Promise<Pick<FunnelState, 'style' | 'reads'>> {
  const config = (await tx.get(db.doc(SANAD_CHAT_CONFIG_DOC))).data(), style = chatStyle(convId, config?.share);
  return { ...(style ? { style } : {}), ...(config?.reads === true ? { reads: true } : {}) };
}
export async function ensureConversation(db: Firestore, input: Parameters<typeof initialConversation>[0]): Promise<Conversation> {
  const ref = conversationRef(db, input.convId);
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (snap.exists) return storedConversation(snap.data())!;
    const drawn = input.transport === 'gateway' ? await drawChat(db, tx, input.convId) : {};
    const doc = initialConversation({ ...drawn, ...input, style: input.style ?? drawn.style });
    tx.create(ref, doc); return doc;
  });
}
// Two providers × (try + retry) × 60 s + voice transcription + storage latency stay far below 600 s.
export async function acquireLease(db: Firestore, convId: string, owner: string, nowMs: number, leaseMs = 600_000):
Promise<{ ok: true; doc: Conversation } | { ok: false }> {
  const ref = conversationRef(db, convId);
  return db.runTransaction(async tx => {
    const doc = storedConversation((await tx.get(ref)).data());
    if (!doc || (doc.lease && doc.lease.owner !== owner && doc.lease.untilMs > nowMs)) return { ok: false };
    const lease = { owner, untilMs: nowMs + leaseMs };
    tx.update(ref, { lease }); return { ok: true, doc: { ...doc, lease } };
  });
}
export async function releaseLease(db: Firestore, convId: string, owner: string): Promise<void> {
  const ref = conversationRef(db, convId);
  await db.runTransaction(async tx => {
    if ((await tx.get(ref)).data()?.lease?.owner === owner) tx.update(ref, { lease: null });
  });
}
export async function renewLease(db: Firestore, convId: string, owner: string, nowMs: number): Promise<boolean> {
  const ref = conversationRef(db, convId);
  return db.runTransaction(async tx => {
    const lease = (await tx.get(ref)).data()?.lease;
    if (lease?.owner !== owner || lease.untilMs <= nowMs) return false;
    tx.update(ref, { lease: { owner, untilMs: nowMs + 600_000 } }); return true;
  });
}
export async function hasProcessedInbound(db: Firestore, convId: string, inboundId: string): Promise<boolean> {
  validateInboundId(inboundId);
  return (await conversationRef(db, convId).collection('inbound').doc(inboundId).get()).exists;
}
export async function commitTurn(db: Firestore, input: {
  convId: string; owner: string; nowMs: number; state: FunnelState; transcript: TranscriptEntry[];
  leaseNowMs?: number;
  inboundId: string | null; consents: ConsentRecord[]; handoff: HandoffEvent | null; events: FunnelEvent[]; rotateSubject: boolean;
  gateway?: GatewayTurnContext; replies?: OutboundReply[]; /** By reply index. */ asks?: (OpenAsk | null)[]; triggerAtMs?: number; /** Never delivered between midnight and eight. */ dayOnly?: boolean;
  automaticReturnSeq?: number;
  /** Fence a delayed expiry against a subsequent activation, inside the turn commit itself. */
  expiryAtMs?: number;
  activationId?: string;
  digestId?: string;
  digestDelayedId?: string;
  summaryId?: string;
  masterReminder?: { questionId?: InterviewQuestionId; reminderId: string; hash: string; version: number };
  reminderEnv?: Record<string, string | undefined>;
}): Promise<boolean> {
  if (input.inboundId !== null) validateInboundId(input.inboundId);
  for (const consent of input.consents) validateInboundId(consent.inboundId);
  if (input.handoff?.inboundId != null) validateInboundId(input.handoff.inboundId);
  const ref = conversationRef(db, input.convId);
  return db.runTransaction(async tx => {
    const doc = (await tx.get(ref)).data() as Conversation | undefined;
    if (!doc || doc.lease?.owner !== input.owner || doc.lease.untilMs <= (input.leaseNowMs ?? input.nowMs)) throw new StaleFunnelLease();
    const oldGrant = input.rotateSubject ? await tx.get(db.collection(OAUTH.tokens).doc(input.convId)) : null;
    const offered = doc.state.master?.offered;
    if (offered && !offered.interviewQuestion && input.state.master?.hash === offered.hash && input.state.master.version === offered.version
      && (!input.state.master.offered || input.state.master.offered.sentAtMs <= offered.sentAtMs)) input.state.master.offered = offered;
    // Dispatch can finish while the engine holds its turn lease. Preserve proof for the same question.
    for (const key of ['processingNotice', 'cardQuestion'] as const) {
      const q = doc.state[key], next = input.state[key];
      if ((q?.sentAtMs ?? q?.firstSentAtMs) != null && next?.atMs === q!.atMs && next.inboundId === q!.inboundId && (next.index ?? 0) === (q!.index ?? 0)) input.state[key] = q;
    }
    // So did the message that tells them a model reads what they write.
    if (doc.state.readsToldAtMs != null && input.state.readsToldAtMs == null && input.state.reads && !input.rotateSubject) {
      input.state.readsToldAtMs = doc.state.readsToldAtMs; if (doc.state.hears) input.state.hears = true;
    }
    // The previous copy of the same notice went out while this turn was asking it again: its delivery still counts.
    const notice = doc.state.processingNotice, again = input.state.processingNotice, delivered = notice?.firstSentAtMs ?? notice?.sentAtMs;
    if (delivered != null && again && !input.rotateSubject && noticeCovers(notice!.version, again.version)
      && again.sentAtMs == null && delivered >= (input.state.freshStartAtMs ?? 0)) {
      input.state.processingNotice = resentQuestion(again, notice);
    }
    // The fields menu is one fixed text: a copy that went out during this turn answers for the one asked now.
    const menu = input.state.jobSearch?.menu;
    if (menu && menu.sentAtMs == null && !input.rotateSubject) {
      const shown = doc.state.jobSearch?.menu;
      input.state.jobSearch!.menu = shown?.atMs === menu.atMs && shown.inboundId === menu.inboundId && shown.index === menu.index ? shown : resentQuestion(menu, shown);
    }
    const offer = input.state.offerQuestion;
    if (offer && offer.sentAtMs == null && !input.rotateSubject) {
      const shown = doc.state.offerQuestion;
      input.state.offerQuestion = shown?.atMs === offer.atMs && shown.inboundId === offer.inboundId && shown.index === offer.index ? shown
        // A question already on their screen keeps counting while a newer copy is on its way — unless this turn made a new offer.
        : offer.firstSentAtMs == null && doc.state.stage !== 'paywall' || shown?.version !== offer.version ? offer : resentQuestion(offer, shown);
    }
    const guidedQ = input.state.guided?.question;
    if (guidedQ && guidedQ.sentAtMs == null && !input.rotateSubject) {
      const shown = doc.state.guided?.question;
      if (shown?.version === guidedQ.version) input.state.guided!.question = shown.atMs === guidedQ.atMs && shown.inboundId === guidedQ.inboundId && shown.index === guidedQ.index
        ? shown : resentQuestion(guidedQ, shown);
    }
    const methods = doc.state.payment?.menu, asked = input.state.payment?.menu;
    if (methods && asked && asked.sentAtMs == null && !input.rotateSubject) {
      input.state.payment!.menu = asked.atMs === methods.atMs && asked.inboundId === methods.inboundId && asked.index === methods.index ? methods
        // «2» in the older text with every account is another way to pay than «2» in the list.
        : methods.version && methods.version !== asked.version ? asked : resentQuestion(asked, methods);
    }
    const q = doc.state.onboarding?.question, next = input.state.onboarding?.question;
    if (q?.sentAtMs != null && next?.atMs === q.atMs && next.inboundId === q.inboundId && (next.index ?? 0) === (q.index ?? 0)
      && input.state.onboarding) input.state.onboarding.question = q;
    const interview = input.state.master?.interview, dispatched = doc.state.master?.interview?.question;
    if (dispatched?.sentAtMs != null && interview?.question?.atMs === dispatched.atMs
      && interview.question.inboundId === dispatched.inboundId && interview.question.index === dispatched.index) {
      interview.question = dispatched;
      if (offered?.interviewQuestion) input.state.master!.offered = offered;
    }
    if (input.expiryAtMs !== undefined) {
      const sub = (await tx.get(db.collection('sanad_subscriptions').doc(input.convId))).data();
      if (!sub?.expiryTurnPending || (sub.pendingActivationId && !sub.pendingActivationAwaiting) || !['expired', 'ended'].includes(sub.status)
        || sub.expiredAtMs !== input.expiryAtMs) throw new StaleSubscriptionExpiry();
    }
    if (input.activationId !== undefined) {
      const sub = (await tx.get(db.collection('sanad_subscriptions').doc(input.convId))).data();
      // Legacy simulator controls have no subscription yet. A saga turn must still own the pending
      // activation: a process paused beyond its lease cannot replay an older activation over a renewal.
      if (sub && (sub.status !== 'active' || sub.pendingActivationId !== input.activationId)) throw new StaleSubscriptionActivation();
    }
    const handoffRef = input.handoff ? db.collection(SANAD_HANDOFFS_COLLECTION)
      .doc(`${input.convId}_${input.handoff.inboundId ?? 'evt' + input.handoff.atMs}`) : null;
    const gatewayRef = input.gateway ? db.collection('gateway_conversations').doc(input.gateway.gatewayConversationId) : null;
    const workRef = input.gateway?.workId ? db.collection(SANAD_GATEWAY_WORK_COLLECTION).doc(input.gateway.workId) : null;
    // Together: each round trip is a third of a second that the customer waits.
    const [handoffExists, kill, gatewayDoc, workDoc] = await Promise.all([handoffRef ? tx.get(handoffRef).then(snap => snap.exists) : false,
      gatewayRef && input.replies?.length ? customerKillState(db, input.convId, tx) : null, gatewayRef ? tx.get(gatewayRef) : null, workRef ? tx.get(workRef) : null]);
    // A retried card held for the morning, and they write at night: they are awake, so it no longer waits. The half hour after eight catches one let go and not sent yet.
    const heldForMorning = gatewayRef && input.gateway?.workId && input.inboundId && input.nowMs < cairoAt(businessYmd(input.nowMs), '08:30')
      ? (await tx.get(db.collection('sanad_outbox').where('gatewayConversationId', '==', gatewayRef.id).where('status', '==', 'queued'))).docs.filter(d => d.data().dayOnly !== undefined) : [];
    // «كمّل» was written before a STOP that is already saved: the stop came last. Nothing of the return is kept, whatever is still waiting in line.
    const savedStop = (gatewayDoc?.data()?.sanad as GatewaySanadField | undefined)?.stopInboundAtMs;
    if (savedStop != null && (input.triggerAtMs ?? input.nowMs) <= savedStop && input.events.some(event => event.name === 'stop_lifted')) {
      input.state = { ...doc.state, lastGenuineInboundMs: input.state.lastGenuineInboundMs };
      input.replies = []; input.consents = []; input.events = []; input.transcript = input.transcript.filter(e => e.dir !== 'out');
    }
    if (input.automaticReturnSeq !== undefined && (gatewayDoc?.data()?.sanad?.seq !== input.automaticReturnSeq
      || gatewayDoc?.data()?.sanad?.owner !== 'sanad')) throw new StaleFunnelLease();
    const mergedWork = input.gateway?.merged?.length
      ? await tx.getAll(...input.gateway.merged.map(m => db.collection(SANAD_GATEWAY_WORK_COLLECTION).doc(m.workId))) : [];
    const digestRef = input.digestId ? db.collection('sanad_digests').doc(input.digestId) : null;
    const digest = digestRef ? (await tx.get(digestRef)).data() as Digest | undefined : undefined;
    let digestReason: string | null = null;
    if (digestRef) {
      const g = gatewayDoc?.data(), skip = digestSkipReason(doc.state);
      // Nothing to send before the translation: a colleague in the chat does not end the day's list (#180).
      const waits = !!digest?.awaitingTranslation && !digest.items.length && !digest.gmailReconnect && !!g && !g.optedOut
        && listHold(g.sanad) === 'return' && (skip === null || skip === 'handoff');
      digestReason = !digest || digest.status !== 'built' ? 'unavailable'
        : !digestSubjectAvailable(digest, doc) ? 'erased' : waits ? 'awaiting_translation' : skip
          ?? (g && (g.sanad?.owner !== 'sanad' || g.optedOut || g.sanad?.stopped || g.sanad?.stopRequestedAtMs != null
            || g.sanad?.stopInboundAtMs != null || gatewayErasureActive(g.sanad)) ? 'gateway_control' : null)
          ?? (!digest.items.length && !digest.gmailReconnect ? (digest.awaitingTranslation ? 'awaiting_translation' : 'no_ready_items') : null);
      if (digestReason || !(input.replies?.length || input.transcript.some(e => e.dir === 'out'))) {
        digestReason ??= 'no_reply'; input.replies = []; input.transcript = [];
      }
      // A concurrent STOP / erasure may have changed the state outside this turn's lease.
      input.state = doc.state;
    }
    const summaryRef = input.summaryId ? db.collection('sanad_summaries').doc(input.summaryId) : null;
    const summary = summaryRef ? (await tx.get(summaryRef)).data() as Summary | undefined : undefined;
    let summaryReason: string | null = null;
    if (summaryRef) {
      const g = gatewayDoc?.data();
      summaryReason = !summary || summary.status !== 'built' ? 'unavailable'
        : erasureActive(doc.state, doc.purge) || summary.subjectId !== doc.subjectId ? 'erased' : digestSkipReason(doc.state)
          ?? (g && (g.sanad?.owner !== 'sanad' || g.optedOut || g.sanad?.stopped || g.sanad?.stopRequestedAtMs != null
            || g.sanad?.stopInboundAtMs != null || gatewayErasureActive(g.sanad)) ? 'gateway_control' : null)
          ?? (!summaryHasContent(summary) ? 'nothing_to_say' : null);
      if (!summaryReason && summary?.offers?.includes('autopilot')) {
        const daily = await readDailyConfig(db, tx);
        if (!autopilotSupplyAvailable(doc) || (!daily.enabled && doc.transport !== 'sim') || !daily.autopilotEnabled) summaryReason = 'autopilot_disabled';
      }
      if (summaryReason || !(input.replies?.length || input.transcript.some(e => e.dir === 'out'))) {
        summaryReason ??= 'no_reply'; input.replies = []; input.transcript = [];
      }
      input.state = doc.state;
      if (!summaryReason && summary?.offers?.includes('autopilot') && !summary.weekly) {
        input.state = { ...doc.state, autopilot: { status: 'off', onAtMs: null, offAtMs: null, consent: null,
          ...doc.state.autopilot, offeredAtMs: input.nowMs, offerSummaryId: input.summaryId! } };
      }
    }
    const reminder = input.masterReminder;
    const reminderRef = reminder ? db.collection(MASTER_REMINDERS).doc(reminder.reminderId) : null;
    const reminderVersionRef = reminder ? db.collection(MASTER_REMINDER_VERSIONS).doc(`${input.convId}_${reminder.hash}`) : null;
    let reminderAllowed = false, reminderCount = 0;
    if (reminder && reminderRef && reminderVersionRef) {
      const [old, version, master, subscription, subject, runtimeDoc] = await tx.getAll(reminderRef, reminderVersionRef,
        db.doc(`sanad_cv_masters/${input.convId}`), db.doc(`sanad_subscriptions/${input.convId}`),
        db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(doc.subjectId), db.doc('sanad_config/runtime'));
      const runtime = resolveSanadRuntime(input.reminderEnv ?? process.env, runtimeDoc.data() ?? null);
      const daily = await readDailyConfig(db, tx), g = gatewayDoc?.data();
      const killed = await readCustomerKill(db, input.convId, tx);
      reminderCount = version.data()?.count ?? 0;
      reminderAllowed = !old.exists && reminderCount < MASTER_REMINDER_MAX_PER_HASH && daily.enabled && runtime.enabled && !runtime.killed && !runtime.dryRun
        && !killed && !subject.data()?.revoked
        && reminder.reminderId === masterReminderId(input.convId, businessYmd(input.nowMs))
        && masterReminderCurrent(doc, storedMasterDoc(master.data()), subscription.data(), reminder, input.nowMs)
        && (doc.transport === 'sim' || (!!g && g.sanad?.owner === 'sanad' && !g.optedOut && !g.sanad?.stopped
          && g.sanad?.stopRequestedAtMs == null && g.sanad?.stopInboundAtMs == null
          && !gatewayErasureActive(g.sanad)
          && (!dogfoodMode(input.reminderEnv) || isDogfoodConversation(g, input.reminderEnv))))
        && !!(input.replies?.length || input.transcript.some(e => e.dir === 'out'));
      if (!reminderAllowed) { input.replies = []; input.transcript = []; }
      // Approval/control changes can race the turn lease. Never restore an older question/state.
      input.state = doc.state;
      const question = input.state.master?.interview?.question;
      if (reminderAllowed && question && input.inboundId) question.reminderTurnKey = input.inboundId;
    }
    // DECISIONS #85: the translation-delay notice is claimed atomically, once per digest, and
    // only while the committed digest is still skipped for the translation review.
    const delayedRef = input.digestDelayedId ? db.collection('sanad_digest_delay_notices').doc(input.digestDelayedId) : null;
    let delayedAllowed = false;
    if (delayedRef && input.digestDelayedId) {
      const [old, delayedDigest] = await tx.getAll(delayedRef, db.collection('sanad_digests').doc(input.digestDelayedId));
      const d = delayedDigest.data() as Digest | undefined;
      const g = gatewayDoc?.data();
      delayedAllowed = !old.exists && !!d && d.convId === input.convId && d.subjectId === doc.subjectId
        && d.status === 'skipped' && d.reason === 'awaiting_translation' && !erasureActive(doc.state, doc.purge) && digestSkipReason(doc.state) === null
        && !(g && (g.sanad?.owner !== 'sanad' || g.optedOut || g.sanad?.stopped || g.sanad?.stopRequestedAtMs != null
          || g.sanad?.stopInboundAtMs != null || gatewayErasureActive(g.sanad)))
        && !!(input.replies?.length || input.transcript.some(e => e.dir === 'out'));
      if (!delayedAllowed) { input.replies = []; input.transcript = []; }
      input.state = doc.state;
    }
    const previewIndex = (input.replies ?? []).findIndex(r => r.kind === 'text' && r.preview);
    const previewReply = input.replies?.[previewIndex];
    const preview = previewReply?.kind === 'text' ? previewReply.preview : undefined;
    const previewRef = preview ? db.collection(SANAD_PREVIEWS_COLLECTION).doc(doc.numberHash) : null;
    const previewClaim = previewRef ? (await tx.get(previewRef)).data() : null;
    // Old engines marked shown before commit. A card with no committed preview proves that window;
    // recover only that same conversation. All other historical shown claims remain consumed.
    const legacyUncommitted = previewClaim?.status === 'shown' && !previewClaim.pendingEntryId
      && doc.state.stage === 'card' && !doc.state.preview;
    if (preview && (previewClaim?.convId !== input.convId || !['claimed', 'none'].includes(previewClaim.status) && !legacyUncommitted)) throw new Error('Preview claim unavailable');
    const deliverInSim = digestRef && digest && !digestReason && doc.transport === 'sim' && digest.deliveredAtMs === undefined;
    if (gatewayRef && !gatewayDoc?.exists) throw new Error('GatewayConversationMissing');
    if (deliverInSim) await recordDigestDelivery(db, tx, input.digestId!, input.nowMs);
    if (digestRef && digest) tx.update(digestRef, { turnCommittedAtMs: input.nowMs,
      ...(digestReason ? { status: 'skipped', reason: digestReason } : {}) });
    if (summaryRef && summary) tx.update(summaryRef, { turnCommittedAtMs: input.nowMs,
      ...(!summaryReason && doc.transport === 'sim' && summary.deliveredAtMs === undefined ? { deliveredAtMs: input.nowMs } : {}),
      ...(summaryReason ? { status: 'skipped', reason: summaryReason } : {}) });
    if (delayedAllowed && delayedRef && input.digestDelayedId) {
      tx.create(delayedRef, { convId: input.convId, subjectId: doc.subjectId, digestId: input.digestDelayedId, createdAtMs: input.nowMs,
        ...(doc.transport === 'sim' ? { sentAtMs: input.nowMs } : {}) });
    }
    if (reminderAllowed && reminderRef && reminderVersionRef && reminder) {
      tx.create(reminderRef, { convId: input.convId, subjectId: doc.subjectId, ymd: businessYmd(input.nowMs),
        ...(reminder.questionId ? { questionId: reminder.questionId } : {}),
        hash: reminder.hash, version: reminder.version, createdAtMs: input.nowMs,
        ...(doc.transport === 'sim' ? { sentAtMs: input.nowMs } : {}) });
      tx.set(reminderVersionRef, { convId: input.convId, subjectId: doc.subjectId, hash: reminder.hash,
        count: reminderCount + 1, atMs: input.nowMs });
    }
    if (previewRef && preview) {
      const entryId = `${input.convId}_${input.inboundId ?? `evt${input.nowMs}`}_${previewIndex}`;
      tx.update(previewRef, preview.status === 'none'
        ? { status: 'claimed', lastNoneAtMs: input.nowMs, noneCount: (previewClaim?.noneCount ?? 0) + 1, updatedAtMs: input.nowMs }
        : doc.transport === 'sim'
          ? { status: 'shown', vacancyIds: preview.vacancyIds, shownAtMs: input.nowMs, updatedAtMs: input.nowMs }
          : { status: 'claimed', pendingEntryId: entryId, updatedAtMs: input.nowMs });
    }
    if (gatewayRef && input.gateway) {
      let sanad = gatewayDoc!.data()?.sanad as GatewaySanadField | undefined;
      if (!sanad) throw new Error('GatewayOwnershipMissing');
      const flipped = input.state.owner === 'human' && sanad.owner === 'sanad';
      if (flipped) sanad = flipToHuman(sanad, { reason: 'handoff', detail: input.state.handoff?.reason,
        decidedBy: 'sanad', nowMs: input.nowMs });
      const control = input.events.some(event => event.name === 'erased') ? 'erasure'
        : input.events.some(event => event.name === 'stopped') ? 'stop' : null;
      // Confirmed controls (including voice commands) need the same fences as direct gateway commands.
      const inboundAtMs = input.triggerAtMs ?? input.nowMs;
      const consent = input.consents.find(c => c.kind === 'processing' && c.decision === 'granted'
        && c.inboundId === input.inboundId && c.atMs === input.state.consent?.atMs);
      const barrier = Math.max(sanad.erasureRequestedAtMs ?? 0, sanad.erasureInboundAtMs ?? 0,
        doc.state.erasureRequestedAtMs ?? 0, doc.purge?.dueAtMs ?? 0);
      if (consent && barrier && consent.atMs > barrier && inboundAtMs > (sanad.erasureInboundAtMs ?? 0)
        && (sanad.erasureInputSeq == null || !workDoc || workDoc.data()?.seq > sanad.erasureInputSeq)) {
        input.state.erasureRequestedAtMs = barrier;
        input.state.freshStartAtMs = consent.atMs;
        sanad = { ...sanad, freshStartAtMs: consent.atMs };
      }
      sanad = { ...sanad, convId: input.convId, stage: input.state.stage,
        searchNoticeAtMs: input.state.jobSearch?.noticeAtMs ?? null,
        ...(input.state.stage === 'stopped' ? { stopped: true } : {}),
        ...(control === 'stop' ? { stopRequestedAtMs: Math.max(sanad.stopRequestedAtMs ?? 0, input.nowMs),
          stopInboundAtMs: Math.max(sanad.stopInboundAtMs ?? 0, inboundAtMs) } : {}),
        ...(control === 'erasure' ? { erasureRequestedAtMs: Math.max(sanad.erasureRequestedAtMs ?? 0, input.nowMs),
          erasureInboundAtMs: Math.max(sanad.erasureInboundAtMs ?? 0, inboundAtMs),
          ...(workDoc?.data()?.seq != null ? { erasureInputSeq: Math.max(sanad.erasureInputSeq ?? 0, workDoc.data()!.seq) } : {}) } : {}),
        ...(input.handoff ? { handoff: { reason: input.handoff.reason, priority: input.handoff.priority,
          atMs: input.handoff.atMs, status: 'pending' as const } } : {}) };
      // A merge keeps an old `claim`: it is written whenever it is, or was, there.
      const claim = input.state.owner === 'human' && input.state.handoff?.claim === true;
      if (sanad.handoff && (claim || sanad.handoff.claim || gatewayDoc!.data()?.sanad?.handoff?.claim)) sanad = { ...sanad, handoff: { ...sanad.handoff, claim } };
      tx.set(gatewayRef, { sanad }, { merge: true });
      const stopAt = Math.max(sanad.stopInboundAtMs ?? sanad.stopRequestedAtMs ?? 0, sanad.lastStopAtMs ?? 0);
      // They came back after «وقف». A STOP newer than this message stays, and the campaign opt-out always does: they asked for Sanad, not for offers.
      const lifted = input.events.some(event => event.name === 'stop_lifted') && !control && inboundAtMs > stopAt;
      if (lifted) {
        tx.set(gatewayRef, { optedOut: false, sanad: { stopped: false, stopRequestedAtMs: FieldValue.delete(), stopInboundAtMs: FieldValue.delete(), lastStopAtMs: stopAt } }, { merge: true });
      }
      if (control === 'stop') {
        const optedOutAt = Timestamp.fromMillis(input.nowMs);
        tx.set(gatewayRef, { optedOut: true, optedOutAt, campaignOptedOut: true, campaignOptedOutAt: optedOutAt }, { merge: true });
        const phone = normalizePhoneForConversationId(gatewayDoc!.data()?.clientPhone);
        if (phone) tx.set(db.collection('broadcast_optouts').doc(phone), {
          id: phone, phone, clientName: gatewayDoc!.data()?.clientName || null, optedOutAt, source: 'sanad_stop',
        }, { merge: true });
      }
      const turnKey = input.summaryId ?? input.inboundId ?? `evt${input.nowMs}`;
      // This turn shows the card again: the held copy never leaves. Otherwise it goes out now, before the new reply.
      const profile = heldForMorning.length ? input.state.profile : null, cards = profile ? [cardTextAr(profile), cardTextAr(profile, true)] : [];
      const shownAgain = (input.replies ?? []).some(reply => reply.kind === 'text' && cards.some(card => reply.text.includes(card)));
      for (const held of heldForMorning) tx.update(held.ref, shownAgain ? { status: 'cancelled', reason: 'superseded' } : { dayOnly: false, notBeforeMs: input.nowMs });
      (input.replies ?? []).forEach((reply, index) => {
        // Staff ownership permits ONLY the acknowledgement of the control applied (or the stop lifted) in this turn.
        const acknowledgement = reply.kind === 'text'
          && (control === 'stop' && reply.text === copy.STOPPED || control === 'erasure' && reply.text === copy.ERASED
            || lifted && reply.text === copy.BACK_WITH_STAFF);
        const cancelled = kill?.killed || sanad.owner === 'human' && !flipped && !acknowledgement;
        tx.create(db.collection('sanad_outbox')
          .doc(`${input.summaryId ? 'summary_' : ''}${input.convId}_${turnKey}_${index}`), {
          convId: input.convId, subjectId: doc.subjectId, transport: 'gateway', session: input.gateway!.session,
          gatewayConversationId: input.gateway!.gatewayConversationId, kind: input.digestId || input.summaryId || reminder || input.digestDelayedId ? 'proactive' : 'reply',
          ...(input.digestId ? { digestId: input.digestId } : {}),
          ...(input.digestId && digest?.translationRecovery ? { translationRecovery: true } : {}),
          ...(input.summaryId ? { summaryId: input.summaryId } : {}),
          ...(reminder ? { masterReminderId: reminder.reminderId } : {}),
          ...(reply.kitApplicationId ? { kitApplicationId: reply.kitApplicationId } : {}),
          ...(reply.kind === 'text' && reply.preview?.status === 'shown'
            ? { preview: { numberHash: doc.numberHash, vacancyIds: reply.preview.vacancyIds } } : {}),
          text: reply.kind === 'text' ? reply.text : reply.caption,
          ...(reply.kind === 'document' ? { document: { fileId: reply.fileId, fileName: reply.fileName,
            mimeType: reply.mimeType, caption: reply.caption, ...(reply.masterReview ? { masterReview: reply.masterReview } : {}) } } : {}), index, turnKey,
          stage: input.state.stage, ...(input.asks?.[index] ? { ask: input.asks[index] } : {}),
          killGeneration: kill!.generation, ownerSeq: sanad.seq, status: cancelled ? 'cancelled' : 'queued', createdAtMs: input.nowMs,
          triggerAtMs: input.triggerAtMs ?? input.nowMs, control, ...(input.dayOnly ? { dayOnly: true } : {}),
          notBeforeMs: input.nowMs, attempts: 0, lease: null, ...(cancelled ? { reason: kill?.killed ? 'customer_killed' : 'not_owner' } : {}),
        });
      });
      if (workRef && workDoc?.data()?.status === 'pending') tx.update(workRef,
        { status: 'done', doneAtMs: input.nowMs, updatedAtMs: input.nowMs });
      mergedWork.forEach((work, i) => {
        if (work.data()?.status !== 'pending') return;
        tx.update(work.ref, { status: 'done', reason: 'merged', doneAtMs: input.nowMs, updatedAtMs: input.nowMs });
        tx.set(ref.collection('inbound').doc(input.gateway!.merged![i].inboundId), { atMs: input.nowMs });
      });
      if (input.gateway.storedFileId && input.gateway.messageDocId) tx.update(
        db.collection('gateway_messages').doc(input.gateway.messageDocId), { sanadFileId: input.gateway.storedFileId });
    }
    const entries = doc.transport === 'sim' ? input.transcript : [];
    if (doc.transport === 'sim') (input.replies ?? []).forEach((reply, index) => {
      const patch = questionDispatchPatch(input.state, input.inboundId ?? `evt${input.nowMs}`, index, input.nowMs,
        `sim_${input.inboundId ?? input.nowMs}_${index}`, reply.kind === 'text' ? reply.text : undefined);
      if (reply.kind === 'text' && noticePatch(input.state, reply.text, input.nowMs)['state.readsToldAtMs']) input.state.readsToldAtMs = input.nowMs;
      if (patch['state.master.interview.question'] && input.state.master?.interview) {
        input.state.master.interview.question = patch['state.master.interview.question'];
        if (patch['state.master.offered']) input.state.master.offered = patch['state.master.offered'];
      }
      if (patch['state.processingNotice']) input.state.processingNotice = patch['state.processingNotice'];
      if (patch['state.cardQuestion']) input.state.cardQuestion = patch['state.cardQuestion'];
      if (patch['state.offerQuestion']) input.state.offerQuestion = patch['state.offerQuestion'];
      if (patch['state.payment.menu'] && input.state.payment) input.state.payment.menu = patch['state.payment.menu'];
      if (patch['state.jobSearch.menu'] && input.state.jobSearch) input.state.jobSearch.menu = patch['state.jobSearch.menu'];
      if (patch['state.onboarding.question'] && input.state.onboarding) input.state.onboarding.question = patch['state.onboarding.question'];
      if (patch['state.guided.question'] && input.state.guided?.question) input.state.guided.question = { ...input.state.guided.question, ...patch['state.guided.question'] };
    });
    if (oldGrant?.data()?.status === 'connected') tx.update(oldGrant.ref,
      { status: 'revoke_pending', updatedAtMs: input.nowMs, reason: 'erasure' });
    if (input.rotateSubject) tx.set(db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(doc.subjectId),
      { revoked: true, revokedAt: new Date(input.nowMs), reason: 'erasure' });
    tx.update(ref, {
      state: { ...input.state, lastGenuineInboundMs: doc.state.lastGenuineInboundMs == null ? input.state.lastGenuineInboundMs
        : Math.max(doc.state.lastGenuineInboundMs, input.state.lastGenuineInboundMs ?? 0) }, seq: doc.seq + entries.length, updatedAtMs: input.nowMs, lease: null,
      ...(input.rotateSubject ? { subjectId: newSubjectId(), revokedSubjects: [...new Set([...doc.revokedSubjects ?? [], doc.subjectId])],
        purge: { dueAtMs: input.nowMs, reason: 'erasure' } } : {}),
    });
    if (input.inboundId !== null && (!reminder || reminderAllowed) && (!input.digestDelayedId || delayedAllowed)) tx.set(ref.collection('inbound').doc(input.inboundId), { atMs: input.nowMs });
    entries.forEach((entry, index) => {
      const seq = doc.seq + index + 1;
      tx.create(ref.collection('messages').doc(String(seq).padStart(8, '0')), { ...entry, seq });
    });
    input.consents.forEach(consent => tx.set(db.collection(SANAD_CONSENTS_COLLECTION)
      .doc(`${input.convId}_${consent.kind}_${consent.inboundId}`),
    { ...consent, convId: input.convId, numberHash: doc.numberHash, transport: doc.transport }));
    if (handoffRef && !handoffExists) tx.create(handoffRef,
      { ...input.handoff, convId: input.convId, transport: doc.transport, status: 'pending' });
    input.events.forEach((event, eventIndex) => tx.create(db.collection(SANAD_FUNNEL_EVENTS_COLLECTION).doc(),
      { ...event, convId: input.convId, transport: doc.transport, turnSeq: doc.seq + 1, eventIndex, ...(input.state.style ? { chat: input.state.style } : {}) }));
    return (!reminder || reminderAllowed) && (!input.digestDelayedId || delayedAllowed);
  });
}
export async function readTranscript(db: Firestore, convId: string, limit = 300): Promise<TranscriptMessage[]> {
  const snap = await conversationRef(db, convId).collection('messages').orderBy('seq', 'desc').limit(limit).get();
  return snap.docs.map(d => d.data() as TranscriptMessage).reverse();
}
export async function listSimConversations(db: Firestore, staffUid: string): Promise<(Conversation & { convId: string })[]> {
  const snap = await db.collection(SANAD_CONVERSATIONS_COLLECTION).where('sim.staffUid', '==', staffUid).get();
  return snap.docs.map(d => ({ ...d.data() as Conversation, convId: d.id })).filter(d => d.transport === 'sim')
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs).slice(0, 50);
}
/** Bounded batches; all callers use a single equality filter or a subcollection. */
export async function deleteQuery(db: Firestore, query: Query): Promise<void> {
  for (;;) {
    const snap = await query.limit(400).get();
    if (snap.empty) return;
    await deleteRefs(db, snap.docs.map(d => d.ref));
  }
}
export async function deleteRefs(db: Firestore, refs: DocumentReference[]): Promise<void> {
  for (let i = 0; i < refs.length; i += 400) {
    const batch = db.batch(); refs.slice(i, i + 400).forEach(ref => batch.delete(ref)); await batch.commit();
  }
}
