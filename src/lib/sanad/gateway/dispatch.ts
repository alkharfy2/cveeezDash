import { autopilotSupplyAvailable } from '../daily/autopilot-supply';
import { noticePatch, questionDispatchPatch } from '../funnel/question-dispatch';
import { decideReply, SENT_KEPT, sentHash, withoutNotice, type OpenAsk, type SentAsk } from '../funnel/open-ask';
import { SANAD_GATEWAY_WORK_COLLECTION, type GatewayWorkItem } from './work';
import { planListSent } from '../plans/store';
import { searchStep } from '../funnel/guided-copy';
import { AI_NOTICE, isRoutingQuestion, CONSENT_FILE_WAITING, EDIT_NOTED, EDITS_DONE, PAYWALL_MENU, ASK_REASON, OFFER_GOODBYE, RECEIPT_PROMPT, METHOD_NOTED, SUBSCRIBE_PROMPT, isOfferQuestion, PICK_METHOD_AGAIN, isSearchHelp, isSearchPrompt, paymentListOf } from '../funnel/copy';
import { hasStoredSafetyConflict } from '../jobs/checks';
import { recordPreviewDelivery, type PreviewDelivery } from '../funnel/preview-claim';
import { gatewayErasureActive, listHold } from './ownership';
import { erasureActive } from '../funnel/erasure';
import { reachoutHoldUntil } from '@/lib/gateway/waha-timelock';
import { sanadReplyLimit } from '@/lib/gateway/sanad-reply-limit';
import { randomUUID } from 'node:crypto';
import { FieldValue, Timestamp, type DocumentData, type Firestore, type Query } from 'firebase-admin/firestore';
import { liveDeliveryEnabled, type SanadRuntime } from '../config';
import { dogfoodMode, isDogfoodConversation, isStaffTester } from '../dogfood';
import { sanadIdKey } from '../funnel/ids';
import { sanadLog } from '../redact';
import { gatewaySendAddress } from '@/lib/gateway/normalize';
import { parseGatewaySessions } from './config';
import { gatewayInboundId, gatewayMessageRef } from './ids';
import { flipToHuman, textHash, type GatewaySanadField } from './ownership';
import { ackStateFromIndex, markSessionInflight, registerSanadMessage, SANAD_ACKS_COLLECTION, SHARED_INFLIGHT_FIELD, type AckIndex } from './acks';
import { SANAD_FILES_COLLECTION, SANAD_FILE_SUBJECTS_COLLECTION, readFileForSubject } from '../storage/files';
import type { SanadBlobStore } from '../storage/blob-store';
import { recordDigestDelivery } from '../daily/delivery';
import { readDailyConfig } from '../daily/config';
import { cairoAt, readAllocConfig } from '../alloc/config';
import { kitTransportBlock } from '../alloc/ledger';
import { businessYmd } from '@/lib/tz';
import { applyKitDelivery, recordSummaryDelivery } from '../daily/summary-delivery';
import { readCustomerKill } from '../safety/kill';
import type { Summary } from '../daily/types';
import type { FunnelState } from '../funnel/types';
import type { Allocation } from '../alloc/types';
import type { TailoredRecord } from '../cv/application';
import { storedMasterDoc } from '../cv/store';
import type { Conversation } from '../funnel/store';
import { MASTER_REMINDERS, masterReminderCurrent } from '../daily/master-reminder-store';
import type { OpsAlertDeps } from '../ops/alert';
import { alertRestriction, holdRestriction, restrictionReason, type RestrictionHold } from './restrictions';
import { claimRestrictionSlot, sanadHealthUntil } from './restriction-slot';

export interface SanadOutboxEntry extends PreviewDelivery {
  restrictionQueued?: boolean;
  masterReminderId?: string;
  digestId?: string;
  translationRecovery?: true;
  summaryId?: string;
  kitApplicationId?: string;
  id: string; convId: string; gatewayConversationId: string; session: string; kind: 'reply' | 'proactive';
  /** Whose data this answers; a restart after an erasure is another subject. Absent on entries queued before 2026-12-23. */
  subjectId?: string;
  text: string; ownerSeq: number; killGeneration?: number; createdAtMs: number; turnKey: string; index: number;
  document?: { fileId: string; fileName: string; mimeType: 'application/pdf'; caption: string; masterReview?: { version: number; hash: string } };
  triggerAtMs?: number; control?: 'stop' | 'erasure' | null;
  /** The step this turn left them in, and the question the text ends with (funnel/open-ask.ts). Absent on entries queued before 2026-12-26. */
  stage?: string; ask?: OpenAsk;
  /** The question was taken off: it is on their screen already, or a newer one follows. What is left asks nothing. */
  askDropped?: 'on_screen' | 'newer';
  /** An automatic retry finished it: it may have waited for a session, and nobody is woken for it. */
  dayOnly?: boolean;
  /** Why it waits or ended. */
  reason?: string;
  capRecovery?: { atMs: number; stage: 'routing' | 'job_search' };
  status: 'queued' | 'sending' | 'sent' | 'dry_run' | 'cancelled' | 'denied' | 'failed' | 'needs_review';
  notBeforeMs: number; attempts: number; lease: { owner: string; untilMs: number } | null;
  providerMessageId?: string | null; mirroredAtMs?: number;
}
export interface DispatchDeps extends Pick<OpsAlertDeps, 'alertOwner' | 'adminIds' | 'bell' | 'push'> {
  db: Firestore; env?: Record<string, string | undefined>; now(): number; sleep(ms: number): Promise<void>;
  runtimeFresh(): Promise<SanadRuntime>;
  claimSlot(p: { session: string; kind: 'sanad_reply' | 'sanad_proactive'; dailyCap: number; subCap?: number;
    minGapMs: number; nowMs: number }): Promise<{ allowed: boolean; reason: string }>;
  recordSuccess(session: string): Promise<void>;
  recordFailure(session: string, kind: 'sanad_reply' | 'sanad_proactive'): Promise<void>;
  send(session: string, address: string, text: string, beforeSend: () => Promise<boolean>): Promise<string | null | { aborted: true }>;
  blobStore?: SanadBlobStore;
  sendFile?(session: string, address: string, file: { data: string; filename: string; mimetype: string; caption: string },
    beforeSend: () => Promise<boolean>): Promise<string | null | { aborted: true }>;
  mirror(input: { entry: SanadOutboxEntry; conversation: DocumentData; providerMessageId: string | null; dryRun: boolean }): Promise<void>;
  /** Tests only; production always runs the ledger's kitTransportBlock. */
  kitGate?: typeof kitTransportBlock;
}
export interface DispatchOptions { gatewayConversationId?: string; limit?: number; budgetMs?: number }
interface GatewaySendConfig { replyDailyCap: number; proactiveSubCap: number; minGapMs: number; proactivePerCustomerPerDay: number }
export function resolveGatewaySendConfig(doc: DocumentData = {}, session = ''): GatewaySendConfig {
  const number = (key: string, fallback: number, max = Number.MAX_SAFE_INTEGER) =>
    typeof doc[key] === 'number' && Number.isSafeInteger(doc[key]) && doc[key] >= 0 ? Math.min(doc[key], max) : fallback;
  const replyDailyCap = sanadReplyLimit(session, number('replyDailyCap', 300, 300));
  return { replyDailyCap, proactiveSubCap: number('proactiveSubCap', 30, 30),
    minGapMs: number('minGapMs', 4000), proactivePerCustomerPerDay: number('proactivePerCustomerPerDay', 2, 2) };
}
/** They wrote again and that message is not read yet: a question waits this long for its reply, which may answer it. The message's own worker sends both. */
const NEWER_MESSAGE_MS = 25_000;
const cairoFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' });
const burstPrompts = new Set([CONSENT_FILE_WAITING, PAYWALL_MENU, EDIT_NOTED, EDITS_DONE, ASK_REASON, OFFER_GOODBYE, RECEIPT_PROMPT, METHOD_NOTED, PICK_METHOD_AGAIN]);
/** A reply proves a question was shown only to the person it answered. Entries queued before 2026-12-23 carry no subject: they count while
 * nobody erased anything in this chat. */
const sameSubject = (entry: SanadOutboxEntry, doc: DocumentData): boolean => entry.subjectId === undefined
  ? doc.state?.erasureRequestedAtMs == null : entry.subjectId === doc.subjectId;
export function outboxCairoDay(now: number): string { return cairoFormatter.format(new Date(now)); }
const compare = (a: SanadOutboxEntry, b: SanadOutboxEntry) => a.createdAtMs - b.createdAtMs
  || a.turnKey.localeCompare(b.turnKey) || a.index - b.index || a.id.localeCompare(b.id);
const proactiveTurn = (entry: SanadOutboxEntry) => entry.digestId ? `digest_${entry.digestId}`
  : entry.summaryId ? `summary_${entry.summaryId}` : `entry_${entry.id}`;
// The delay notice already used the morning turn. Recovery must leave the evening turn available,
// including when the notice was sent by an older version with its own entry-based counter key.
const countsProactiveTurn = (entry: SanadOutboxEntry) => entry.kind === 'proactive' && !(entry.digestId && entry.translationRecovery);
function commitProactiveTurn(daily: DocumentData | null | undefined, entry: SanadOutboxEntry) {
  const turns = { ...daily?.turns }, reserved = { ...daily?.reserved }, reservedTurns = { ...daily?.reservedTurns };
  const key = proactiveTurn(entry), count = (daily?.count ?? 0) + (turns[key] ? 0 : 1);
  turns[key] = true; delete reserved[entry.id]; delete reservedTurns[entry.id];
  return { count, turns, reserved, reservedTurns };
}

/** No transport is retried after it has possibly been called. Only queued entries can be claimed. */

/** Audit #12 (Dec 21): a master review PDF that vanished before transport was cancelled silently — no offer was
 * recorded, «1» got «النسخة الجديدة في الطريق» forever and the reminders skipped it. Record the loss and schedule the
 * funnel's outage retry now; the retry re-renders and resends (bounded by FUNNEL_LIMITS.masterDeliveryResends), then
 * hands off. Only for the master still on offer, while Sanad owns the review. */
async function masterDeliveryLost(db: Firestore, convId: string, review: { version: number; hash: string }, nowMs: number): Promise<void> {
  const ref = db.collection('sanad_conversations').doc(convId);
  try {
    await db.runTransaction(async tx => {
      const st = (await tx.get(ref)).data()?.state as FunnelState | undefined, m = st?.master;
      if (!st || !m || m.hash !== review.hash || m.version !== review.version || st.owner !== 'sanad' || st.stage !== 'cv_review') return;
      const count = (m.deliveryLost?.hash === review.hash ? m.deliveryLost.count : 0) + 1;
      tx.update(ref, { 'state.master.deliveryLost': { hash: review.hash, version: review.version, count, atMs: nowMs },
        'state.outageRetry': { kind: 'master', attempt: count, dueAtMs: nowMs } });
    });
  } catch { sanadLog.warn('gateway-dispatch', 'master delivery loss not recorded', { convId }); }
}

export async function dispatchSanadOutbox(deps: DispatchDeps, opts: DispatchOptions = {}) {
  const { db } = deps, env = deps.env ?? process.env;
  const counts = { sent: 0, dryRun: 0, cancelled: 0, denied: 0, failed: 0, needsReview: 0, held: 0, mirrored: 0 };
  try { sanadIdKey(env); } catch { return counts; }
  const started = deps.now(), wallStarted = Date.now(), budget = Math.max(0, opts.budgetMs ?? 40_000);
  const withinBudget = () => Math.max(deps.now() - started, Date.now() - wallStarted) < budget;
  const collection = db.collection('sanad_outbox');
  const scope = (query: Query) => opts.gatewayConversationId ? query.where('gatewayConversationId', '==', opts.gatewayConversationId) : query;
  const refFor = (entry: SanadOutboxEntry) => collection.doc(entry.id);
  const gatewayFor = (entry: SanadOutboxEntry) => db.collection('gateway_conversations').doc(entry.gatewayConversationId);
  const dailyFor = (entry: SanadOutboxEntry, day = outboxCairoDay(deps.now())) => db.collection('sanad_outbox_daily').doc(`${entry.convId}_${day}`);
  const [configDoc, recovering, unmirrored] = await Promise.all([
    db.doc('sanad_config/gateway').get().then((snap): DocumentData => snap.data() ?? {}, (): DocumentData => {
      sanadLog.error('gateway-dispatch', 'gateway config unreadable; using safe defaults'); return { replyDailyCap: 300 };
    }),
    // Every query here is bounded and selects only live work: the outbox keeps every sent entry, so a scan of
    // all 'sent' entries would grow with history on every webhook and every tick.
    scope(collection.where('status', '==', 'sending')).limit(50).get(), scope(collection.where('mirrorPending', '==', true)).limit(50).get()]);

  // Every transition of a claimed entry is conditional on the exact lease owner.
  async function finish(entry: SanadOutboxEntry, owner: string, patch: DocumentData, handoff = false, expiredOnly = false) {
    return db.runTransaction(async tx => {
      const current = (await tx.get(refFor(entry))).data();
      if (current?.status !== 'sending' || current.lease?.owner !== owner) return false;
      if (expiredOnly && current.lease.untilMs > deps.now()) return false;
      const sessionRef = db.doc(`gateway_sessions/${entry.session}`);
      const hold = (await tx.get(sessionRef)).data()?.sanadRestriction as RestrictionHold | undefined;
      const gateway = handoff ? await tx.get(gatewayFor(entry)) : null;
      const queued = handoff ? await tx.get(collection.where('gatewayConversationId', '==', entry.gatewayConversationId)
        .where('status', '==', 'queued')) : null;
      const dailyRef = current.reservationDay || (patch.status === 'dry_run' && countsProactiveTurn(entry)) ? dailyFor(entry, current.reservationDay) : null;
      const daily = dailyRef ? (await tx.get(dailyRef)).data() : null;
      const proofRef = db.collection('sanad_conversations').doc(entry.convId);
      const proofDoc = patch.status === 'dry_run' && entry.kind === 'reply' ? (await tx.get(proofRef)).data() : null, proofState = proofDoc?.state;
      if (patch.status === 'dry_run') await recordPreviewDelivery(db, tx, entry.id, entry, deps.now());
      if (proofState) {
        const proof = { ...noticePatch(proofState, entry.text, deps.now(), sameSubject(entry, proofDoc!)),
          ...(entry.askDropped ? {} : questionDispatchPatch(proofState, entry.turnKey, entry.index, deps.now(), undefined, entry.document ? undefined : entry.text,
            sameSubject(entry, proofDoc!))) };
        if (Object.keys(proof).length) tx.update(proofRef, proof);
      }
      // Ambiguous sends retain their daily reservation: they may have reached the customer.
      if (dailyRef && patch.status !== 'needs_review') {
        const reserved = { ...daily?.reserved }; delete reserved[entry.id];
        const reservedTurns = { ...daily?.reservedTurns }; delete reservedTurns[entry.id];
        const dailyPatch = patch.status === 'dry_run' ? commitProactiveTurn(daily, entry) : { reserved, reservedTurns };
        tx.set(dailyRef, dailyPatch, { mergeFields: Object.keys(dailyPatch) });
      }
      tx.update(refFor(entry), { ...patch, lease: null, updatedAtMs: deps.now() });
      if (hold?.probe?.owner === owner) tx.update(sessionRef, { 'sanadRestriction.probe': null,
        // An ambiguous/crashed probe is NEVER replayed. Wait another conservative hold before a different probe.
        ...(patch.status === 'needs_review' ? { 'sanadRestriction.endsAtMs': deps.now() + hold.defaultMs } : {}) });
      const sanad = gateway?.data()?.sanad as GatewaySanadField | undefined;
      // S3#13: a late failure (expired lease, lost response) never replaces a newer human ownership decision, e.g. a
      // moderator who took over meanwhile; rewriting it as a system hand-off would let auto-return take it back.
      // Campaign 2026-12-22: at the daily reply cap the customer gets nothing, so the team must see the chat
      // (escalated + a note), not a silent «مع الفريق» that no alert ever points to.
      const capped = entry.kind === 'reply' && typeof patch.reason === 'string' && patch.reason.includes('cap_reached')
        && !patch.reason.includes('subcap');
      if (sanad?.owner === 'sanad') tx.update(gatewayFor(entry), { sanad: flipToHuman(sanad,
        { reason: 'send_denied', decidedBy: 'sanad', nowMs: deps.now() }),
        ...(capped ? { escalated: true, escalatedAt: Timestamp.fromMillis(deps.now()), escalationReason: 'sanad:reply_cap' } : {}) });
      if (capped && sanad?.owner === 'sanad') tx.set(gatewayFor(entry).collection('notes').doc(`sanad_cap_${outboxCairoDay(deps.now())}`), {
        text: 'سند وصل لحد الردود اليومي للرقم ومقدرش يرد على العميل ده. العميل مستني رد من الفريق.',
        createdBy: 'sanad-system', createdByName: 'سند', createdAt: Timestamp.fromMillis(deps.now()), isPinned: true });
      for (const other of queued?.docs ?? []) tx.update(other.ref, { status: 'cancelled', reason: 'send_denied', lease: null });
      return true;
    });
  }
  async function mirror(entry: SanadOutboxEntry) {
    const owner = randomUUID();
    const claimed = await db.runTransaction(async tx => {
      const current = (await tx.get(refFor(entry))).data();
      if (!current || !['sent', 'dry_run'].includes(current.status) || current.mirroredAtMs !== undefined
        || (current.lease && current.lease.untilMs > deps.now())) return null;
      const conversation = (await tx.get(gatewayFor(entry))).data();
      if (!conversation) return null;
      tx.update(refFor(entry), { lease: { owner, untilMs: deps.now() + 90_000 } });
      return { entry: { ...current, id: entry.id } as SanadOutboxEntry, conversation };
    });
    if (!claimed) return;
    let succeeded = false;
    try {
      await deps.mirror({ ...claimed, providerMessageId: claimed.entry.providerMessageId ?? null, dryRun: claimed.entry.status === 'dry_run' });
      succeeded = true;
    } catch { sanadLog.error('gateway-dispatch', 'mirror failed; will retry without sending'); }
    await db.runTransaction(async tx => {
      if ((await tx.get(refFor(entry))).data()?.lease?.owner === owner) tx.update(refFor(entry), {
        lease: null, ...(succeeded ? { mirroredAtMs: deps.now(), mirrorPending: FieldValue.delete() } : {}),
      });
    });
    if (succeeded) counts.mirrored++;
  }
  for (const doc of recovering.docs) {
    if (!withinBudget()) return counts;
    const entry = { ...doc.data(), id: doc.id } as SanadOutboxEntry;
    if (entry.lease && entry.lease.untilMs <= deps.now() && await finish(entry, entry.lease.owner,
      { status: 'needs_review', reason: 'expired_lease' }, true, true)) counts.needsReview++;
  }
  // Mirror retries have a separate lease and can never re-enter the transport path.
  for (const doc of unmirrored.docs) {
    if (!withinBudget()) return counts;
    if (doc.data().mirroredAtMs === undefined) await mirror({ ...doc.data(), id: doc.id } as SanadOutboxEntry);
  }
  const queued = await scope(collection.where('status', '==', 'queued')).limit(200).get();
  const groups = new Map<string, SanadOutboxEntry[]>();
  for (const doc of queued.docs) {
    const entry = { ...doc.data(), id: doc.id } as SanadOutboxEntry;
    const group = groups.get(entry.gatewayConversationId) ?? []; group.push(entry); groups.set(entry.gatewayConversationId, group);
  }
  const stoppedSessions = new Set<string>(); let processed = 0, stopRun = false;
  const notifiedSessions = new Set<string>();
  // Campaign 2026-12-22: the query returns document-id order, so with a backlog the same customers were reached first on
  // every tick and others waited half an hour. Replies go before daily messages, then whoever has waited longest.
  for (const entries of groups.values()) entries.sort(compare);
  const waiting = [...groups.values()].sort((a, b) =>
    Number(!a.some(e => e.kind === 'reply')) - Number(!b.some(e => e.kind === 'reply'))
    || Math.min(...a.map(e => e.createdAtMs)) - Math.min(...b.map(e => e.createdAtMs)));
  for (const entries of waiting) {
    const sessionName = entries[0].session;
    if (!notifiedSessions.has(sessionName)) {
      notifiedSessions.add(sessionName);
      const session = (await db.doc(`gateway_sessions/${sessionName}`).get()).data();
      let hold = session?.sanadRestriction as RestrictionHold | undefined;
      const lock = session?.reachoutTimelock;
      if (lock?.isActive && (lock.endsAtMs == null || lock.endsAtMs > deps.now())
        && (!hold || (!hold.active && lock.endsAtMs > deps.now() && lock.endsAtMs !== hold.providerEndMs))) {
        const runtime = await deps.runtimeFresh();
        if (runtime.enabled && !runtime.killed && !runtime.dryRun) hold = await holdRestriction(db, sessionName, 463, deps.now(), lock.endsAtMs);
      }
      // The lifted note is normally sent right after the probe; this is only a short crash-recovery window.
      if (hold?.active || (hold?.liftedAtMs && deps.now() - hold.liftedAtMs < 60 * 60_000)) await alertRestriction({ ...deps, runtime: await deps.runtimeFresh() }, sessionName, hold, !hold.active);
    }
    // Grows while it runs: see its last line.
    for (const entry of entries) {
      if (stopRun || !withinBudget() || processed >= (opts.limit ?? 50)) return counts;
      if (stoppedSessions.has(entry.session) && entry.kind === 'proactive') continue;
      const config = resolveGatewaySendConfig(configDoc, entry.session);
      // Retry only the min-gap hold, always starting again from a queued lease and fresh gates.
      for (;;) {
        if (!withinBudget()) return counts;
        const owner = randomUUID();
        const claimed = await db.runTransaction(async tx => {
          // Read together: a round trip to Firestore is 150-500 ms here, and one after another they were most of the wait in this queue.
          // Only live siblings: a conversation's whole outbox history must not be read on every claim.
          const [entrySnap, sessionSnap, ...live] = await Promise.all([tx.get(refFor(entry)), tx.get(db.doc(`gateway_sessions/${entry.session}`)),
            ...['queued', 'sending'].map(status => tx.get(collection
              .where('gatewayConversationId', '==', entry.gatewayConversationId).where('status', '==', status)))] as const);
          const current = entrySnap.data();
          if (current?.status !== 'queued') return false;
          const hold = sessionSnap.data()?.sanadRestriction as RestrictionHold | undefined;
          const restrictionReleased = hold && ['reachout_timelock', 'message_capped'].includes(current.reason)
            && (!hold.active || hold.endsAtMs <= deps.now());
          if (!(current.notBeforeMs <= deps.now()) && !restrictionReleased) return false;
          if (live.flatMap(snap => snap.docs).some(d => {
            const sibling = d.data();
            // Held for the morning (and for nothing else): it does not hold back what they are waiting for now.
            if (sibling.dayOnly && sibling.reason === 'quiet_hours' && !entry.dayOnly && sibling.notBeforeMs > deps.now()) return false;
            if (hold?.active && entry.kind === 'reply' && !entry.restrictionQueued && sibling.status === 'queued'
              && (sibling.kind === 'proactive' || sibling.restrictionQueued)) return false;
            return compare({ ...sibling, id: d.id } as SanadOutboxEntry, entry) < 0;
          })) return false;
          tx.update(refFor(entry), { status: 'sending', lease: { owner, untilMs: deps.now() + 90_000 },
            attempts: (current.attempts ?? 0) + 1, ...(restrictionReleased ? { notBeforeMs: deps.now() } : {}) });
          return true;
        });
        if (!claimed) { counts.held++; break; }
        let held = false, again = false;
        // Repeated after claimSlot: that awaited call must not hide a STOP, kill or owner change.
        // `final`: the text is already with the transport, so a change of it starts this entry over.
        async function check(reserve: boolean, documentSubjectId?: string, final = false): Promise<{ conversation: DocumentData; dryRun: boolean; providerHold: boolean } | null> {
          const [freshRuntime, sessionDoc] = await Promise.all([deps.runtimeFresh(), db.collection('sanad_gateway_sessions').doc(entry.session).get()]);
          if (!freshRuntime.enabled || freshRuntime.killed) {
            await finish(entry, owner, { status: 'queued', reason: 'runtime_off' }); stopRun = true; held = true; return null;
          }
          const session = sessionDoc.data();
          if (!parseGatewaySessions(env).has(entry.session) || !['live', 'transfer_only'].includes(session?.mode)) {
            await finish(entry, owner, { status: 'queued', reason: 'session_off' });
            stoppedSessions.add(entry.session); held = true; return null;
          }
          const asks = entry.kind === 'reply' && !entry.control && !entry.document && !entry.preview && !entry.kitApplicationId;
          const result = await db.runTransaction(async tx => {
            const [conversationSnap, killed, gatewaySessionSnap, healthSnap, entrySnap, queuedSnap, workSnap] = await Promise.all([
              tx.get(gatewayFor(entry)), readCustomerKill(db, entry.convId, tx, entry), tx.get(db.collection('gateway_sessions').doc(entry.session)),
              tx.get(db.collection('gateway_number_health').doc(entry.session)), tx.get(refFor(entry)),
              asks ? tx.get(collection.where('gatewayConversationId', '==', entry.gatewayConversationId).where('status', '==', 'queued')) : null,
              asks && entry.ask ? tx.get(db.collection(SANAD_GATEWAY_WORK_COLLECTION).where('gatewayConversationId', '==', entry.gatewayConversationId)
                .where('status', '==', 'pending')) : null]);
            const conversation = conversationSnap.data();
            const staff = !!conversation && isStaffTester(conversation, env);
            const delivery = entry.digestId || entry.summaryId || entry.masterReminderId || entry.kitApplicationId;
            // Reuse this transaction read for reminder validation as well as the live-delivery gate.
            const subscription = entry.masterReminderId || (delivery && env.NODE_ENV === 'production' && !staff && liveDeliveryEnabled(env))
              ? (await tx.get(db.doc(`sanad_subscriptions/${entry.convId}`))).data() : undefined;
            const liveCustomer = liveDeliveryEnabled(env) && subscription?.status === 'active' && subscription.test !== true
              && typeof subscription.endsAtMs === 'number' && subscription.endsAtMs > deps.now();
            // Production daily deliveries need staff or an explicit live opt-in. Runtime dry still wins.
            const runtime = delivery && env.NODE_ENV === 'production' && !staff && !liveCustomer
              ? { ...freshRuntime, dryRun: true } : freshRuntime;
            const sanad = conversation?.sanad as GatewaySanadField | undefined;
            const stop = sanad?.stopInboundAtMs ?? sanad?.stopRequestedAtMs;
            const erasure = sanad?.erasureInboundAtMs ?? sanad?.erasureRequestedAtMs;
            const stopAt = typeof stop === 'number' && Number.isFinite(stop) ? stop : null;
            const erasedAt = typeof erasure === 'number' && Number.isFinite(erasure) ? erasure : null;
            const triggerAtMs = entry.triggerAtMs ?? entry.createdAtMs;
            // #180: a colleague who writes in the minute between the list and its sending does not cancel it.
            const listGoesOn = !!entry.digestId && listHold(sanad) === 'return';
            let reason = !conversation ? 'no_conversation' : sanad?.seq !== entry.ownerSeq && !listGoesOn ? 'owner_changed' : null;
            // Recheck even in the final transport guard. A deferred first response
            // is obsolete once a staff reply or another inbound has arrived.
            if (!reason && entry.capRecovery && (entry.kind !== 'reply' || entry.control || entry.document
              || sanad?.owner !== 'sanad' || sanad.stage !== entry.capRecovery.stage || sanad.stopped
              || stopAt != null || erasedAt != null || sanad.lastStaffMessageAtMs != null || conversation?.campaignOptedOut
              || conversation?.lastMessageDirection !== 'inbound' || conversation.messageCount !== 1
              || conversation.lastInboundAt?.toMillis() !== triggerAtMs || conversation.lastMessageAt?.toMillis() !== triggerAtMs
              || triggerAtMs > deps.now() || deps.now() - triggerAtMs >= 86_400_000)) reason = 'recovery_stale';
            // Only confirmed sends count. The echo guard is set before transport and may represent a failure.
            if (!reason && entry.kind === 'reply' && !entry.control && !entry.document
              && (burstPrompts.has(entry.text) || isRoutingQuestion(entry.text) || isSearchPrompt(entry.text))
              && conversation?.sanad?.lastConfirmedHash === textHash(entry.text)
              && deps.now() - conversation.sanad.lastConfirmedAtMs < 60_000) reason = 'duplicate_prompt';
            // The longer list and the offer are only dropped for a message written before the first copy was on their screen: after it, silence would be worse.
            if (!reason && entry.kind === 'reply' && !entry.control && !entry.document && (isSearchHelp(entry.text) || isOfferQuestion(entry.text) || paymentListOf(entry.text) !== null || entry.text.endsWith('\n' + SUBSCRIBE_PROMPT))
              && conversation?.sanad?.lastConfirmedHash === textHash(entry.text) && triggerAtMs <= conversation.sanad.lastConfirmedAtMs) reason = 'duplicate_prompt';
            if (!reason && entry.kind === 'reply' && !entry.control && !entry.document && (
              isRoutingQuestion(entry.text) && sanad?.stage && sanad.stage !== 'routing'
              || entry.text === CONSENT_FILE_WAITING && sanad?.stage && sanad.stage !== 'consent'
              || isSearchPrompt(entry.text)
                && conversation?.lastInboundAt?.toMillis() > triggerAtMs && sanad?.stage !== 'job_search'
            )) reason = 'prompt_superseded';
            // Campaign 2026-12-22: the customer already sent the field or the city this question asks for, and its answer is
            // queued behind it.
            if (!reason && entry.kind === 'reply' && !entry.control && !entry.document && (isSearchPrompt(entry.text) || isSearchHelp(entry.text) || searchStep(entry.text))
              && conversation?.lastInboundAt?.toMillis() > triggerAtMs) {
              // The guided chat (#171) says all it knows each time, so only another of its steps stands for this one.
              if (queuedSnap?.docs.some(d => d.data().kind === 'reply' && (d.data().triggerAtMs ?? 0) > triggerAtMs
                && (!searchStep(entry.text) || searchStep(String(d.data().text ?? ''))))) reason = 'prompt_superseded';
            }
            // K1: a killed customer gets nothing, control replies included; queued turns are dropped, never sent late.
            if (!reason && killed) reason = 'customer_killed';
            if (!reason && triggerAtMs <= Math.max(stopAt ?? -1, sanad?.lastStopAtMs ?? -1) && entry.control !== 'stop') reason = 'stopped';
            if (!reason && entry.control !== 'erasure' && (erasedAt !== null && triggerAtMs <= erasedAt
              || entry.kind === 'proactive' && gatewayErasureActive(sanad))) reason = 'erased';
            if (!reason && conversation?.optedOut === true && stopAt === null) reason = 'opted_out';
            if (!reason && dogfoodMode(env) && !isDogfoodConversation(conversation!, env)) reason = 'dogfood_not_staff';
            if (!reason && entry.document && documentSubjectId !== undefined) {
              const [conv, file, subject] = await Promise.all([
                tx.get(db.collection('sanad_conversations').doc(entry.convId)),
                tx.get(db.collection(SANAD_FILES_COLLECTION).doc(entry.document.fileId)),
                tx.get(db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(documentSubjectId)),
              ]);
              if (conv.data()?.subjectId !== documentSubjectId || file.data()?.status !== 'active'
                || file.data()?.subjectKey !== documentSubjectId || subject.data()?.revoked) reason = 'file_unavailable';
            }
            const currentConversation = !reason && entry.kind === 'proactive'
              ? (await tx.get(db.collection('sanad_conversations').doc(entry.convId))).data() : null;
            const state = currentConversation?.state;
            if (!reason && entry.kind === 'proactive' && (!state?.paid || !state?.consent || ['stopped', 'erased'].includes(state.stage))) reason = 'no_opt_in';
            if (!reason && entry.masterReminderId) {
              const [reminder, conv, master] = await tx.getAll(db.collection(MASTER_REMINDERS).doc(entry.masterReminderId),
                db.doc(`sanad_conversations/${entry.convId}`), db.doc(`sanad_cv_masters/${entry.convId}`));
              const record = reminder.data(), current = conv.data() as Conversation | undefined;
              const subject = current ? await tx.get(db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(current.subjectId)) : null;
              const daily = await readDailyConfig(db, tx);
              if (!daily.enabled) reason = 'daily_disabled';
              else if (!record || record.convId !== entry.convId || record.ymd !== businessYmd(deps.now())) reason = 'stale_reminder';
              else if (!current || subject?.data()?.revoked || record.subjectId !== current.subjectId
                || !masterReminderCurrent(current, storedMasterDoc(master.data()), subscription,
                  { hash: record.hash, version: record.version, questionId: record.questionId }, deps.now())) reason = 'funnel_paused';
            }
            const digestRef = entry.digestId ? db.collection('sanad_digests').doc(entry.digestId)
              : entry.summaryId ? db.collection('sanad_summaries').doc(entry.summaryId) : null;
            const digest = digestRef ? (await tx.get(digestRef)).data() : null;
            if (!reason && entry.kitApplicationId) {
              const kit = entry.summaryId ? (digest as Summary | null)?.kits?.find(k => k.applicationId === entry.kitApplicationId) : undefined;
              if (entry.summaryId) {
                const [allocation, tailored, conv] = kit ? await tx.getAll(db.doc(`sanad_allocations/${kit.allocId}`),
                  db.doc(`sanad_tailored/${kit.applicationId}`), db.doc(`sanad_conversations/${entry.convId}`)) : [];
                const a = allocation?.data() as Allocation | undefined, record = tailored?.data() as TailoredRecord | undefined;
                const [master, posting] = a ? await tx.getAll(db.doc(`sanad_cv_masters/${entry.convId}`),
                  db.doc(`sanad_postings/${a.sourcePostingId}`)) : [];
                const approvedMaster = storedMasterDoc(master?.data()), post = posting?.data();
                const unsafeRoute = a?.vacancyId && post ? await hasStoredSafetyConflict(db, tx, post, a.vacancyId) : false;
                if (!kit || digest?.convId !== entry.convId || digest?.subjectId !== conv?.data()?.subjectId
                  || a?.convId !== entry.convId || a?.applicationId !== kit.applicationId || a.channel !== 'kit'
                  || (a.state !== 'reserved' && (!!entry.document || a.state !== 'delivered'))
                  || (a.state === 'reserved' && (a.deliverDeadlineMs == null || a.deliverDeadlineMs <= deps.now()))
                  || record?.applicationId !== kit.applicationId || record.convId !== entry.convId || record.subjectId !== digest?.subjectId
                  || record.status !== 'ready' || record.contentHash !== kit.contentHash || record.approval?.contentHash !== kit.contentHash
                  || record.review?.verdict === 'rejected'
                  || approvedMaster?.subjectId !== record.subjectId || approvedMaster?.status !== 'approved'
                  || approvedMaster.approval?.hash !== approvedMaster.current.hash || record.masterHash !== approvedMaster.approval?.hash
                  || !post || post.eligible === false || post.closedAtMs != null || unsafeRoute) reason = 'kit_unavailable';
                // S2#4: the same source, employer, link, match, expiry and cap gates delivery would apply.
                else if (await (deps.kitGate ?? kitTransportBlock)(db, tx, a!, deps.now(), kit!.applyUrl)) reason = 'kit_unavailable';
              } else {
                // DECISIONS #83: an immediately delivered kit has no summary; validate it against
                // its allocation and tailored record directly, under the same gates.
                const allocSnap = await tx.get(db.collection('sanad_allocations')
                  .where('applicationId', '==', entry.kitApplicationId).limit(1));
                const a = allocSnap.docs[0]?.data() as Allocation | undefined;
                const [tailored, conv] = a ? await tx.getAll(db.doc(`sanad_tailored/${entry.kitApplicationId}`),
                  db.doc(`sanad_conversations/${entry.convId}`)) : [];
                const record = tailored?.data() as TailoredRecord | undefined;
                const [master, posting] = a ? await tx.getAll(db.doc(`sanad_cv_masters/${entry.convId}`),
                  db.doc(`sanad_postings/${a.sourcePostingId}`)) : [];
                const approvedMaster = storedMasterDoc(master?.data()), post = posting?.data();
                const unsafeRoute = a?.vacancyId && post ? await hasStoredSafetyConflict(db, tx, post, a.vacancyId) : false;
                const daily = await readDailyConfig(db, tx);
                const st = conv?.data()?.state as FunnelState | undefined;
                if (!a || a.convId !== entry.convId || a.channel !== 'kit'
                  || (a.state !== 'reserved' && (!!entry.document || a.state !== 'delivered'))
                  || (a.state === 'reserved' && (a.deliverDeadlineMs == null || a.deliverDeadlineMs <= deps.now()))
                  || !daily.enabled
                  || record?.applicationId !== entry.kitApplicationId || record.convId !== entry.convId
                  || record.subjectId !== conv?.data()?.subjectId || record.status !== 'ready'
                  || record.approval?.contentHash !== record.contentHash || record.review?.verdict === 'rejected'
                  || (entry.document && record.cv?.fileId !== entry.document.fileId)
                  || approvedMaster?.subjectId !== record.subjectId || approvedMaster?.status !== 'approved'
                  || approvedMaster.approval?.hash !== approvedMaster.current.hash || record.masterHash !== approvedMaster.approval?.hash
                  || !post || post.eligible === false || post.closedAtMs != null || unsafeRoute
                  || !st || st.owner !== 'sanad' || st.stage !== 'active' || st.stoppedAtMs != null
                  || erasureActive(st) || st.expiredAtMs != null) reason = 'kit_unavailable';
                else if (await (deps.kitGate ?? kitTransportBlock)(db, tx, a, deps.now(), record.kit?.applyUrl ?? '')) reason = 'kit_unavailable';
              }
            }
            if (!reason && digestRef) {
              const daily = await readDailyConfig(db, tx);
              if (!daily.enabled) reason = 'daily_disabled';
              else if (digest?.offers?.includes('autopilot') && (!autopilotSupplyAvailable(currentConversation ?? undefined) || !daily.autopilotEnabled)) reason = 'autopilot_disabled';
              else if (!digest || digest.status !== 'built' || digest.ymd !== businessYmd(deps.now())) reason = 'stale_digest';
              else if (entry.digestId && deps.now() >= cairoAt(digest.ymd, (await readAllocConfig(db, tx)).ackDeadlineLocal)) reason = 'stale_digest';
              else if (!state || state.owner !== 'sanad' && !(listGoesOn && state.handoff?.reason === 'moderator') || state.stage !== 'active' || state.stoppedAtMs != null
                || erasureActive(state) || state.expiredAtMs != null) reason = 'funnel_paused';
            }
            const day = outboxCairoDay(deps.now()), dailyRef = dailyFor(entry, day);
            const daily = !reason && countsProactiveTurn(entry) ? (await tx.get(dailyRef)).data() : null;
            const reserved = { ...daily?.reserved } as Record<string, string>;
            const reservedTurns = { ...daily?.reservedTurns } as Record<string, string>;
            const turn = proactiveTurn(entry);
            const heldTurns = new Set(Object.keys(reserved).map(id => reservedTurns[id] ?? id));
            const ownsTurn = daily?.turns?.[turn] || heldTurns.has(turn);
            if (!reason && countsProactiveTurn(entry) && !ownsTurn && (daily?.count ?? 0)
              + [...heldTurns].filter(key => !daily?.turns?.[key]).length >= config.proactivePerCustomerPerDay) reason = 'customer_daily_cap';
            const gatewaySession = !reason ? gatewaySessionSnap.data() : null;
            const health = !reason ? healthSnap.data() : null;
            const current = entrySnap.data();
            // One live question (Dec 26: «دوس موافق» three times after the yes). Every answer leaves; a question only while it is the one to ask.
            let dropped: SanadOutboxEntry['askDropped'], rest: string | null = null, proof: SentAsk | null = null, newerMessage = false;
            // The first reply told them that a model reads what they write, after this one was written: once is enough.
            const funnel = !reason && entry.text.includes(AI_NOTICE) ? (await tx.get(db.collection('sanad_conversations').doc(entry.convId))).data() : null;
            const bare = funnel && sameSubject(entry, funnel) && (funnel.state?.readsToldAtMs ?? 0) > entry.createdAtMs ? withoutNotice(entry) : null;
            if (!reason && asks) {
              const later = (queuedSnap?.docs ?? []).map(d => ({ ...d.data(), id: d.id }) as SanadOutboxEntry)
                .filter(other => other.kind === 'reply' && other.turnKey !== entry.turnKey && compare(entry, other) < 0);
              const decision = decideReply({ ...entry, ...bare }, triggerAtMs, later, sanad?.sent ?? []);
              if (decision.send === 'rest') {
                proof = decision.proof; rest = decision.text;
                if (decision.dropped === 'copy') reason = 'duplicate_prompt';
                else { dropped = decision.dropped; if (rest === null) reason = 'prompt_superseded'; }
              } else newerMessage = decision.asks && !!workSnap?.docs.some(d => { const work = d.data() as GatewayWorkItem;
                return (work.nextAttemptAt ?? 0) <= deps.now() && deps.now() - work.createdAtMs < NEWER_MESSAGE_MS; });
            }
            const asked = proof ? (await tx.get(db.collection('sanad_conversations').doc(entry.convId))).data() : null;
            // The copy they are looking at asked this turn's question: an answer to it counts.
            const proofPatch = proof && asked?.state ? questionDispatchPatch(asked.state, entry.turnKey, entry.index, proof.atMs, proof.ref, entry.text, sameSubject(entry, asked)) : {};
            const proveQuestion = () => { if (Object.keys(proofPatch).length) tx.update(db.collection('sanad_conversations').doc(entry.convId), proofPatch); };
            if (current?.status !== 'sending' || current.lease?.owner !== owner || current.lease.untilMs <= deps.now()) return null;
            const reservationRef = current.reservationDay ? dailyFor(entry, current.reservationDay) : null;
            const reservation = reservationRef ? (await tx.get(reservationRef)).data() : null;
            const releaseReservation = () => {
              if (gatewaySession?.sanadRestriction?.probe?.owner === owner) tx.update(db.doc(`gateway_sessions/${entry.session}`), {
                'sanadRestriction.probe': null,
              });
              if (reservationRef) {
                const remaining = { ...reservation?.reserved }; delete remaining[entry.id];
                const remainingTurns = { ...reservation?.reservedTurns }; delete remainingTurns[entry.id];
                tx.set(reservationRef, { reserved: remaining, reservedTurns: remainingTurns }, { mergeFields: ['reserved', 'reservedTurns'] });
              }
            };
            if (reason) {
              releaseReservation();
              if (reason !== 'kit_unavailable' && digestRef && digest?.status === 'built' && digest.deliveredAtMs === undefined) tx.update(digestRef, { status: 'skipped', reason });
              proveQuestion();
              tx.update(refFor(entry), { status: 'cancelled', reason, lease: null, ...(dropped ? { askDropped: dropped } : {}) }); return { cancelled: true, reason };
            }
            if (newerMessage) {
              releaseReservation();
              tx.update(refFor(entry), { status: 'queued', lease: null, reason: 'newer_message' });
              return { held: true };
            }
            const cut: Pick<SanadOutboxEntry, 'text' | 'ask' | 'askDropped'> | null = rest !== null && dropped ? { text: rest, askDropped: dropped } : bare;
            if (cut) {
              proveQuestion();
              tx.update(refFor(entry), { ...cut, ask: cut.ask ?? FieldValue.delete(), ...(final ? { status: 'queued', lease: null, reason: 'question_dropped' } : {}) });
              if (final) { releaseReservation(); return { held: true, cut }; }
            }
            const haltedUntilMs = sanadHealthUntil(health);
            if (haltedUntilMs > deps.now()) {
              releaseReservation();
              tx.update(refFor(entry), { status: 'queued', lease: null, notBeforeMs: haltedUntilMs, reason: 'number_halted' });
              return { held: true };
            }
            const knownRestriction = gatewaySession?.sanadRestriction as RestrictionHold | undefined;
            const rawLock = gatewaySession?.reachoutTimelock;
            const knownLock = knownRestriction && (rawLock?.endsAtMs == null || rawLock.endsAtMs === knownRestriction.providerEndMs);
            const timelockUntil = knownLock || (entry.kind === 'reply' && !current.restrictionQueued)
              ? null : reachoutHoldUntil(gatewaySession?.reachoutTimelock, deps.now());
            if (timelockUntil !== null) {
              releaseReservation();
              tx.update(refFor(entry), { status: 'queued', lease: null, notBeforeMs: timelockUntil, reason: 'reachout_timelock' });
              return { held: true };
            }
            const restriction = gatewaySession?.sanadRestriction as RestrictionHold | undefined;
            if (restriction?.active && (entry.kind === 'proactive' || current.restrictionQueued)) {
              if (restriction.probe && restriction.probe.owner !== owner) {
                const probeEntry = (await tx.get(collection.doc(restriction.probe.entryId))).data();
                // Erasure/cancellation can remove a probe before transport. Never leave an orphaned
                // session-wide fence; sending/ambiguous entries still use the normal crash recovery.
                if (!probeEntry || !['sending', 'needs_review'].includes(probeEntry.status)) restriction.probe = null;
              }
              const probe = restriction.probe;
              if (restriction.endsAtMs > deps.now() || (probe && probe.owner !== owner)) {
                releaseReservation();
                tx.update(refFor(entry), { status: 'queued', lease: null,
                  notBeforeMs: Math.max(restriction.endsAtMs, deps.now()), reason: restrictionReason(restriction.code) });
                return { held: true };
              }
            }
            const morning = cairoAt(businessYmd(deps.now()), '08:00');
            if (entry.dayOnly && deps.now() < morning) {
              releaseReservation();
              tx.update(refFor(entry), { status: 'queued', lease: null, notBeforeMs: morning, reason: 'quiet_hours' }); entry.reason = 'quiet_hours';
              return { held: true };
            }
            if (gatewaySession?.status !== 'WORKING') {
              releaseReservation();
              tx.update(refFor(entry), { status: 'queued', lease: null, notBeforeMs: deps.now() + 5 * 60_000, reason: 'session_down' });
              return { held: true };
            }
            if (restriction?.active && (entry.kind === 'proactive' || current.restrictionQueued)
              && reserve && !runtime.dryRun && !restriction.probe) tx.update(db.doc(`gateway_sessions/${entry.session}`), {
              'sanadRestriction.probe': { entryId: entry.id, owner },
            });
            if (reserve && countsProactiveTurn(entry)) {
              reserved[entry.id] = owner;
              reservedTurns[entry.id] = turn;
              tx.set(dailyRef, { reserved, reservedTurns }, { mergeFields: ['reserved', 'reservedTurns'] });
              tx.update(refFor(entry), { reservationDay: day });
            }
            // The echo guard must exist BEFORE the transport call: WhatsApp's fromMe echo of this very message can
            // reach the webhook before the post-send transaction commits, and an unrecognised echo would hand the
            // chat to a human (save.ts isSanadEcho).
            if (reserve && !runtime.dryRun) tx.update(gatewayFor(entry), {
              'sanad.lastSendTextHash': textHash(cut?.text ?? entry.text), 'sanad.lastSendAtMs': deps.now(),
            });
            return { ...(cut ? { cut } : {}), conversation: conversation!, dryRun: runtime.dryRun,
              providerHold: (health?.haltedUntilMs ?? 0) > deps.now() && haltedUntilMs !== health?.haltedUntilMs };
          });
          if (result && 'cancelled' in result) {
            counts.cancelled++;
            if ('reason' in result && result.reason === 'file_unavailable' && entry.document?.masterReview) {
              await masterDeliveryLost(db, entry.convId, entry.document.masterReview, deps.now());
            }
          }
          if (result && 'cut' in result && result.cut) { Object.assign(entry, result.cut); if (!result.cut.ask) delete entry.ask; again = final; }
          if (result && 'held' in result) held = true;
          return result && 'conversation' in result && result.conversation ? { conversation: result.conversation, dryRun: result.dryRun, providerHold: result.providerHold } : null;
        }
        let checked: Awaited<ReturnType<typeof check>>;
        try { checked = await check(false); }
        catch { await finish(entry, owner, { status: 'queued', reason: 'check_error' }); held = true; checked = null; }
        if (!checked) { if (held) counts.held++; else processed++; if (held) break; else { entry.status = 'cancelled'; break; } }
        if (checked.dryRun) {
          // Dry proactive turns reserve the same customer slot transactionally, without claiming a number slot.
          // This also keeps concurrent dry dispatchers from both admitting the third turn.
          if (entry.kind === 'proactive' && !await check(true)) { if (held) counts.held++; else processed++; break; }
          if (await finish(entry, owner, { status: 'dry_run', mirrorPending: true })) { counts.dryRun++; await mirror(entry); }
          processed++; entry.status = 'dry_run'; break;
        }
        const kind = entry.kind === 'reply' ? 'sanad_reply' : 'sanad_proactive';
        let slot;
        try { slot = await (checked.providerHold ? (p: Parameters<DispatchDeps['claimSlot']>[0]) => claimRestrictionSlot(db, p) : deps.claimSlot)({ session: entry.session, kind, dailyCap: entry.kind === 'reply' ? config.replyDailyCap : 80,
          ...(entry.kind === 'proactive' ? { subCap: config.proactiveSubCap } : {}), minGapMs: config.minGapMs, nowMs: deps.now() }); }
        catch { slot = { allowed: false, reason: 'claim_error' }; }
        if (!slot.allowed) {
          if (slot.reason.includes('cap_reached') || slot.reason.includes('subcap_reached')) {
            if (await finish(entry, owner, { status: 'denied', reason: slot.reason }, true)) counts.denied++;
            processed++; entry.status = 'denied'; break;
          }
          const gap = slot.reason === 'number_min_gap', halted = slot.reason.includes('halted');
          const delay = gap ? config.minGapMs : halted ? 10 * 60_000 : 0;
          await finish(entry, owner, { status: 'queued', reason: slot.reason, notBeforeMs: deps.now() + delay });
          if (gap && delay > 0 && Math.max(deps.now() - started, Date.now() - wallStarted) + delay < budget) {
            await deps.sleep(delay); continue;
          }
          counts.held++; break;
        }
        try { checked = await check(true); }
        catch { await finish(entry, owner, { status: 'queued', reason: 'check_error' }); checked = null; held = true; }
        if (!checked) { if (held) counts.held++; else { processed++; entry.status = 'cancelled'; } break; }
        if (checked.dryRun) {
          if (await finish(entry, owner, { status: 'dry_run', mirrorPending: true })) { counts.dryRun++; await mirror(entry); }
          processed++; entry.status = 'dry_run'; break;
        }
        const address = gatewaySendAddress(checked.conversation);
        if (!address) {
          await finish(entry, owner, { status: 'failed', reason: 'no_address' }, true);
          counts.failed++; processed++; entry.status = 'failed'; break;
        }
        if (!withinBudget()) {
          await finish(entry, owner, { status: 'queued', reason: 'budget' }); counts.held++; break;
        }
        let providerMessageId: string | null;
        const filePayload = entry.document ? { data: '', filename: entry.document.fileName,
          mimetype: entry.document.mimeType, caption: entry.document.caption } : null;
        try {
          const beforeSend = async () => {
            try {
              let documentSubjectId: string | undefined;
              if (entry.document && filePayload) {
                // Read inside the guarded boundary, then re-check every runtime/ownership fence after I/O.
                const subjectId = (await db.collection('sanad_conversations').doc(entry.convId).get()).data()?.subjectId;
                documentSubjectId = subjectId;
                const blobStore = typeof subjectId === 'string' ? deps.blobStore : undefined;
                const file = blobStore && typeof subjectId === 'string'
                  ? await readFileForSubject({ db, store: blobStore }, entry.document.fileId, subjectId) : null;
                if (!file || file.contentType !== 'application/pdf') {
                  if (await finish(entry, owner, { status: 'cancelled', reason: 'file_unavailable' })) {
                    counts.cancelled++;
                    if (entry.document.masterReview) await masterDeliveryLost(db, entry.convId, entry.document.masterReview, deps.now());
                  }
                  return false;
                }
                filePayload.data = Buffer.from(file.bytes).toString('base64');
              }
              const final = await check(false, documentSubjectId, true);
              if (!final) return false;
              if (final.dryRun) {
                await finish(entry, owner, { status: 'queued', reason: 'runtime_dry' }); held = true; return false;
              }
              markSessionInflight(entry.session, deps.now());
              // S3#14: also share it, so the other deployment slot keeps an ack that beats the provider-id index.
              await db.collection('sanad_gateway_sessions').doc(entry.session).set({ [SHARED_INFLIGHT_FIELD]: deps.now() }, { merge: true })
                .catch(() => sanadLog.warn('gateway-dispatch', 'shared inflight marker failed', { session: entry.session }));
              return true;
            } catch {
              await finish(entry, owner, { status: 'queued', reason: 'check_error' }); held = true; return false;
            }
          };
          const result = filePayload
            ? await (() => {
              if (!deps.sendFile) throw new Error('Document transport unavailable');
              return deps.sendFile(entry.session, address, filePayload!, beforeSend);
            })()
            : await deps.send(entry.session, address, entry.text, beforeSend);
          if (result !== null && typeof result === 'object') {
            if (again) continue;
            if (held) counts.held++; else { processed++; entry.status = 'cancelled'; }
            break;
          }
          providerMessageId = result;
          if (providerMessageId) registerSanadMessage(entry.session, providerMessageId, env);
        }
        catch (error) {
          const status = error !== null && typeof error === 'object' && 'status' in error ? error.status : undefined;
          const definite = typeof status === 'number' && status >= 400 && status < 500;
          const code = error && typeof error === 'object' && 'providerCode' in error ? error.providerCode : status;
          if (error && typeof error === 'object' && (code === 463 || code === 475)) {
            const lock = 'reachoutTimelock' in error ? error.reachoutTimelock as { isActive?: boolean; endsAtMs?: number | null } : undefined;
            const endsAtMs = typeof lock?.endsAtMs === 'number' && Number.isFinite(lock.endsAtMs) && lock.endsAtMs > deps.now()
              ? lock.endsAtMs : null;
            const hold = await holdRestriction(db, entry.session, code, deps.now(), endsAtMs);
            if (definite) {
              await finish(entry, owner, { status: 'queued', reason: restrictionReason(code), notBeforeMs: hold.endsAtMs, restrictionQueued: true });
              counts.held++;
            } else {
              // Enforcement still pauses this number, but a 5xx cannot prove this send was rejected.
              if (await finish(entry, owner, { status: 'needs_review', reason: 'transport_ambiguous' }, true)) counts.needsReview++;
              processed++; entry.status = 'needs_review';
            }
            await alertRestriction({ ...deps, runtime: await deps.runtimeFresh() }, entry.session, hold);
            stoppedSessions.add(entry.session); break;
          }
          if (await finish(entry, owner, { status: definite ? 'failed' : 'needs_review', reason: definite ? 'transport_rejected' : 'transport_ambiguous' }, true)) {
            if (definite) counts.failed++; else counts.needsReview++;
          }
          await deps.recordFailure(entry.session, kind);
          processed++; entry.status = definite ? 'failed' : 'needs_review'; break;
        }
        // A failed/ambiguous persistence after acceptance leaves sending for crash recovery, NEVER queued.
        let lifted: RestrictionHold | undefined;
        const sent = await db.runTransaction(async tx => {
          lifted = undefined;
          const review = entry.document?.masterReview;
          const funnelRef = db.collection('sanad_conversations').doc(entry.convId);
          const ackRef = providerMessageId ? db.collection(SANAD_ACKS_COLLECTION).doc(gatewayInboundId(entry.session, providerMessageId, env)) : null;
          const sessionRef = db.doc(`gateway_sessions/${entry.session}`);
          const [entrySnap, conversation, funnelSnap, ackSnap, sessionSnap] = await Promise.all([tx.get(refFor(entry)), tx.get(gatewayFor(entry)),
            review || entry.masterReminderId || entry.kind === 'reply' || entry.text.includes(AI_NOTICE) ? tx.get(funnelRef) : null, ackRef ? tx.get(ackRef) : null, tx.get(sessionRef)]);
          const current = entrySnap.data();
          if (current?.status !== 'sending' || current.lease?.owner !== owner) return false;
          const funnel = funnelSnap?.data() ?? null;
          const early = ackSnap?.data() as AckIndex | undefined;
          const dailyRef = countsProactiveTurn(entry) ? dailyFor(entry, current.reservationDay) : null;
          const daily = dailyRef ? (await tx.get(dailyRef)).data() : null;
          const restriction = sessionSnap.data()?.sanadRestriction as RestrictionHold | undefined;
          const immediateAllocation = entry.kitApplicationId && !entry.summaryId && providerMessageId
            ? (await tx.get(db.collection('sanad_allocations').where('applicationId', '==', entry.kitApplicationId).limit(1))).docs[0]?.data() as Allocation | undefined
            : undefined;
          const immediateDigestRef = immediateAllocation?.convId === entry.convId
            ? db.doc(`sanad_digests/${entry.convId}_${immediateAllocation.digestYmd}`) : null;
          const immediateDigest = immediateDigestRef ? (await tx.get(immediateDigestRef)).data() : null;
          const listSent = entry.digestId ? await planListSent(db, tx, entry.convId, entry.digestId, deps.now()) : null;
          const delivered = early ? ackStateFromIndex(early).ack : undefined;
          if (entry.digestId && delivered && delivered.level >= 2) await recordDigestDelivery(db, tx, entry.digestId, delivered.atMs);
          if ((entry.summaryId || entry.kitApplicationId) && delivered && delivered.level >= 2) await recordSummaryDelivery(db, tx, entry.id, entry, delivered.atMs);
          if (delivered && delivered.level >= 2) await recordPreviewDelivery(db, tx, entry.id, entry, delivered.atMs);
          if (entry.masterReminderId) tx.update(db.collection(MASTER_REMINDERS).doc(entry.masterReminderId), { sentAtMs: deps.now() });
          // Keep only the opaque message key on the list. Kit follow-ups are not the numbered summary.
          const listRef = entry.digestId ? db.doc(`sanad_digests/${entry.digestId}`)
            : entry.summaryId && !entry.kitApplicationId && !entry.document && entry.index === 0
              ? db.doc(`sanad_summaries/${entry.summaryId}`) : null;
          listSent?.();
          if (listRef && providerMessageId) tx.update(listRef, { messageRef: gatewayMessageRef(entry.session, providerMessageId, env),
            ...(entry.digestId ? { sentAtMs: deps.now() } : {}) });
          if (entry.summaryId && entry.kitApplicationId && providerMessageId) {
            tx.update(db.doc(`sanad_summaries/${entry.summaryId}`), {
              [`kitRefs.${gatewayMessageRef(entry.session, providerMessageId, env)}`]: entry.kitApplicationId,
            });
          }
          if (immediateDigestRef && immediateDigest?.subjectId === funnel?.subjectId && providerMessageId
            && immediateDigest?.items?.some((item: { applicationId: string }) => item.applicationId === entry.kitApplicationId)) {
            tx.update(immediateDigestRef, { [`kitRefs.${gatewayMessageRef(entry.session, providerMessageId, env)}`]: entry.kitApplicationId });
          }
          // Bind the pending question to its own reply turn, never an unrelated or superseded outbound.
          const pendingBounce = funnel?.bounceClarify;
          if (entry.kind === 'reply' && entry.index === 0 && !entry.document
            && pendingBounce?.subjectId === funnel?.subjectId && pendingBounce?.inboundId === entry.turnKey) {
            tx.update(funnelRef, { 'bounceClarify.sentAtMs': deps.now(),
              ...(providerMessageId ? { 'bounceClarify.messageRef': gatewayMessageRef(entry.session, providerMessageId, env) } : {}) });
          }
          if (review && funnel?.state?.master?.hash === review.hash && funnel.state.master.version === review.version) {
            tx.update(funnelRef, { 'state.master.offered': { ...review, sentAtMs: deps.now(),
              ...(providerMessageId ? { messageRef: gatewayMessageRef(entry.session, providerMessageId, env) } : {}) },
              ...(funnel.state.master.deliveryLost ? { 'state.master.deliveryLost': FieldValue.delete() } : {}) });
          }
          const told = funnel?.state ? noticePatch(funnel.state, entry.text, deps.now(), sameSubject(entry, funnel)) : {};
          if (Object.keys(told).length) tx.update(funnelRef, told);
          if (funnel?.state && !entry.askDropped && (entry.kind === 'reply' || entry.masterReminderId)) {
            const proof = questionDispatchPatch(funnel.state, entry.turnKey, entry.index, deps.now(),
              providerMessageId ? gatewayMessageRef(entry.session, providerMessageId, env) : undefined, entry.document ? undefined : entry.text,
              sameSubject(entry, funnel));
            if (Object.keys(proof).length) tx.update(funnelRef, proof);
          }
          tx.update(refFor(entry), { status: 'sent', providerMessageId, sentAtMs: deps.now(), lease: null, mirrorPending: true,
            ...(early ? ackStateFromIndex(early) : {}) });
          if (conversation.exists) tx.update(gatewayFor(entry), {
            'sanad.lastSendTextHash': textHash(entry.text), 'sanad.lastSendAtMs': deps.now(),
            'sanad.lastConfirmedHash': textHash(entry.text), 'sanad.lastConfirmedAtMs': deps.now(),
            'sanad.sent': [...(conversation.data()?.sanad as GatewaySanadField | undefined)?.sent ?? [], { h: sentHash(entry.text), atMs: deps.now(),
              ...(entry.subjectId ? { subjectId: entry.subjectId } : {}), ...(entry.ask ? { ask: entry.ask } : {}),
              ...(providerMessageId ? { ref: gatewayMessageRef(entry.session, providerMessageId, env) } : {}) } satisfies SentAsk].slice(-SENT_KEPT),
          });
          if (ackRef) tx.set(ackRef, { ...(early ?? { level: 0, levelAtMs: deps.now(), history: [] }),
            entryId: entry.id, session: entry.session, early: false });
          if (dailyRef) {
            tx.set(dailyRef, commitProactiveTurn(daily, entry), { mergeFields: ['count', 'turns', 'reserved', 'reservedTurns'] });
          }
          if (restriction?.active && restriction.probe?.owner === owner) {
            tx.update(sessionRef, { 'sanadRestriction.active': false, 'sanadRestriction.probe': null, 'sanadRestriction.liftedAtMs': deps.now() });
            lifted = restriction;
          }
          return true;
        });
        if (sent) {
          if (lifted) await alertRestriction({ ...deps, runtime: await deps.runtimeFresh() }, entry.session, lifted, true);
          counts.sent++;
          if (entry.kitApplicationId) {
            try { await applyKitDelivery(db, entry.id); } catch { sanadLog.error('daily:kit', 'delivery pending', { entryId: entry.id }); }
          }
          try { await deps.recordSuccess(entry.session); } catch { sanadLog.error('gateway-dispatch', 'success health write failed'); }
          await mirror(entry);
        }
        processed++; entry.status = 'sent'; break;
      }
      // Any unclaimed/held entry blocks its conversation, including one another dispatcher owns.
      // One held for the morning does not: the claim below checks the siblings again.
      if (entry.status === 'queued' && !(entry.dayOnly && entry.reason === 'quiet_hours')) {
        const restriction = (await db.doc(`gateway_sessions/${entry.session}`).get()).data()?.sanadRestriction;
        if (!restriction?.active || (entry.kind === 'reply' && !entry.restrictionQueued)) break;
      }
      // A reply written while these were on their way could not be claimed by its own dispatcher, and waited for the next tick (up to two minutes).
      if (entry === entries.at(-1)) entries.push(...(await collection.where('gatewayConversationId', '==', entry.gatewayConversationId).where('status', '==', 'queued').get())
        .docs.map(d => ({ ...d.data(), id: d.id }) as SanadOutboxEntry).filter(late => !entries.some(one => one.id === late.id)).sort(compare));
    }
  }
  return counts;
}
