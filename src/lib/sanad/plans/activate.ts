import { createHash, randomUUID } from 'node:crypto';
import { checkPayment } from './payment';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { getSanadRuntime } from '../config';
import { dogfoodMode } from '../dogfood';
import { conversationIdFor, simChatKey, simNumberKey } from '../funnel/ids';
import { gatewayIdentity } from '../gateway/identity';
import { runFunnelTurn, type FunnelTurnDeps } from '../funnel/runner';
import type { FunnelStage } from '../funnel/types';
import { sanadLog } from '../redact';
import { readSanadPlansWithStatus } from './config';
import { returningBuyerEligible } from './returning';
import { alertOps, type OpsAlertDeps } from '../ops/alert';
import { deliverExpiryTurn } from './expire';
import { applyPaidPeriod, awaitingFirstList, DAY_MS, emptySubscription, MAX_PERIODS } from './subscription';
import { heldSeats, releaseSeat, subscriptionRef, SANAD_ACTIVATIONS_COLLECTION, SANAD_WAITLIST_COLLECTION } from './store';
import { subscriptionTransport } from './transport';
import type { SanadPlan, Subscription } from './types';

type PaymentMethod = 'vodafone_cash' | 'instapay' | 'e_wallet' | 'kashier' | 'other' | null;
export interface SaleInput {
  saleId: string; activationId: string; plan: SanadPlan; priceEgp: number; paymentMethod: PaymentMethod;
  by: { uid: string; name: string | null }; gatewayConversationId: string | null; session: string | null;
}
export interface ActivationDeps extends FunnelTurnDeps, Pick<OpsAlertDeps, 'alertOwner' | 'adminIds' | 'bell' | 'push'> { recordSale?(input: SaleInput): Promise<{ saleId: string }> }
export interface ActivationRequest {
  transport: 'gateway' | 'sim'; convId: string;
  gateway?: { conversationId: string; session: string; chatKey: string; numberKey: string };
  sim?: { staffUid: string; label: string; chatKey: string; numberKey: string };
  activationKey: string; paymentId: string | null; planId: string; paymentMethod: PaymentMethod; by: { uid: string; name: string | null };
  test: boolean; nowMs: number; isAdmin?: boolean;
  /** What the staff member saw and confirmed; a different live price, duration or mode needs a fresh confirmation. */
  expected?: { priceEgp: number | null; durationDays: number; test: boolean };
}
export interface Activation {
  paymentId?: string | null;
  activationId: string; convId: string; transport: 'gateway' | 'sim'; gatewayConversationId: string | null; session: string | null;
  planId: string; plan: SanadPlan; priceEgp: number | null; paymentMethod: PaymentMethod; by: { uid: string; name: string | null };
  test: boolean; kind: 'new' | 'renewal'; seatTaken: boolean;
  status: 'awaiting_approval' | 'reserved' | 'sale_recorded' | 'subscribed' | 'done' | 'abandoned' | 'needs_review'; saleId: string | null;
  approvedBy?: { uid: string; name: string | null; atMs: number } | null;
  rejectedBy?: { uid: string; name: string | null; atMs: number };
  abandonedReason?: 'approval_lapsed';
  reviewReason?: string;
  lease: { owner: string; untilMs: number } | null; createdAtMs: number; updatedAtMs: number;
  /** Freeze the guarantee at reservation together with the sold plan. */
  guaranteeTarget: number;
}
export type ActivationResult =
  | { status: 'awaiting_approval'; activationId: string }
  | { status: 'abandoned'; activationId: string; reason?: 'approval_lapsed' }
  | { status: 'done'; activationId: string; kind: 'new' | 'renewal'; saleId: string | null;
      subscription: Pick<Subscription, 'status' | 'track' | 'planId' | 'endsAtMs'>; stage: FunnelStage }
  | { status: 'pending'; activationId: string; step: 'reserved' | 'sale_recorded' | 'subscribed' }
  | { status: 'refused'; reason: string; detail?: string };
const LEASE_MS = 90_000;
const REVIEW_AGE_MS = 2 * 60 * 60_000;
class ActivationEvidenceError extends Error {}
export function saleMatchesActivation(sale: Record<string, unknown> | undefined, a: Activation): boolean {
  const sanad = sale?.sanad as { activationId?: unknown; planId?: unknown } | undefined;
  return !!sale && sanad?.activationId === a.activationId && sanad?.planId === a.planId
    && sale.packageId === a.planId && sale.finalAmount === a.priceEgp && sale.paymentStatus === 'paid'
    && sale.currency === 'EGP' && sale.conversationId === a.gatewayConversationId;
}
async function alertActivationReview(deps: ActivationDeps, a: Activation): Promise<void> {
  // Synthetic/dry-run activations must never notify the real owner.
  if (a.test) return;
  await alertOps(deps, { key: `activation-review:${a.activationId}`, titleAr: 'تفعيل سند محتاج مراجعة',
    bodyAr: 'تفعيل مدفوع متوقف بسبب تعارض في السجلات. راجع الباقات قبل أي تفعيل جديد؛ سجل البيع محفوظ.',
    link: '/dashboard/sanad/plans' });
}
export function activationIdFor(convId: string, activationKey: string): string {
  return 'act_' + createHash('sha256').update(`${convId}:${activationKey}`).digest('hex').slice(0, 40);
}
const refused = (reason: string): ActivationResult => ({ status: 'refused', reason });

async function boundPayment(db: ActivationDeps['db'], tx: Transaction, a: Activation) {
  if (a.test || !a.paymentId) return null;
  const ref = db.collection('sms_payments').doc(a.paymentId);
  return (await tx.get(ref)).data()?.matchedTaskId === `sanad_${a.activationId}` ? ref : null;
}
const releasedPayment = { isMatched: false, matchStatus: 'unmatched', matchedTaskId: null,
  matchedSanadActivationId: null, matchedAt: null, matchedClientName: null, matchedBy: null };

/** Awaiting review has never reserved a seat or recorded a sale. */
async function lapseAwaitingApproval(deps: ActivationDeps, tx: Transaction, a: Activation, nowMs: number): Promise<Activation> {
  const subRef = subscriptionRef(deps.db, a.convId), sub = (await tx.get(subRef)).data() as Subscription | undefined;
  const payment = await boundPayment(deps.db, tx, a);
  if (payment) tx.update(payment, releasedPayment);
  if (sub?.pendingActivationId === a.activationId) tx.update(subRef, {
    pendingActivationId: null, pendingActivationAwaiting: false, activationNotice: 'approval_lapsed', updatedAtMs: nowMs,
  });
  const lapsed: Activation = { ...a, status: 'abandoned', abandonedReason: 'approval_lapsed',
    lease: null, seatTaken: false, updatedAtMs: nowMs };
  tx.set(deps.db.collection(SANAD_ACTIVATIONS_COLLECTION).doc(a.activationId), lapsed);
  return lapsed;
}

async function doneResult(deps: ActivationDeps, a: Activation): Promise<ActivationResult> {
  const [sub, conv] = await Promise.all([subscriptionRef(deps.db, a.convId).get(), deps.db.doc(`sanad_conversations/${a.convId}`).get()]);
  const s = sub.data() as Subscription;
  return { status: 'done', activationId: a.activationId, kind: a.kind, saleId: a.saleId,
    subscription: { status: s.status, track: s.track, planId: s.planId, endsAtMs: s.endsAtMs }, stage: conv.data()?.state?.stage ?? 'new' };
}
/** All transitions are fenced by an expiring owner lease; the external sale uses a deterministic id. */
async function continueActivation(deps: ActivationDeps, a: Activation, owner: string, nowMs: number, resumeOnly: boolean): Promise<ActivationResult> {
  if (a.status === 'needs_review') { await alertActivationReview(deps, a); return refused('activation_needs_review'); }
  if (a.status === 'awaiting_approval') return { status: 'awaiting_approval', activationId: a.activationId };
  const db = deps.db, ref = db.collection(SANAD_ACTIVATIONS_COLLECTION).doc(a.activationId);
  const startedAtMs = a.approvedBy?.atMs ?? a.createdAtMs;
  const started = Date.now(), clock = () => nowMs + Date.now() - started;
  async function transition(patch: Partial<Activation>): Promise<boolean> {
    return db.runTransaction(async tx => {
      const current = (await tx.get(ref)).data() as Activation;
      if (current.lease?.owner !== owner || current.lease.untilMs <= clock()) return false;
      tx.update(ref, { ...patch, lease: { owner, untilMs: clock() + LEASE_MS }, updatedAtMs: clock() }); return true;
    });
  }
  async function unlock(): Promise<void> {
    await db.runTransaction(async tx => {
      if ((await tx.get(ref)).data()?.lease?.owner === owner) tx.update(ref, { lease: null });
    });
  }
  try {
    if (a.status === 'reserved') {
      const saleId = a.test ? null : `sanad_${a.activationId}`;
      const existingSale = saleId ? await db.doc(`sales/${saleId}`).get() : null;
      const hasSale = existingSale?.exists ?? false;
      if (hasSale && !saleMatchesActivation(existingSale!.data(), a)) throw new ActivationEvidenceError('sale_mismatch');
      if (!a.test && !hasSale && !resumeOnly) {
        const { valid } = await readSanadPlansWithStatus(db);
        if (!valid) return refused('plans_config_invalid');
        const sub = (await subscriptionRef(db, a.convId).get()).data() as Subscription | undefined;
        if (a.plan.returning && !await returningBuyerEligible(db, sub, a.gatewayConversationId, clock(), undefined, a.activationId))
          return refused('returning_not_eligible');
      }
      if (!a.test && !hasSale) {
        if (resumeOnly) {
          if (startedAtMs <= nowMs - 2 * 60 * 60_000) {
            const abandoned = await db.runTransaction(async tx => {
              const current = (await tx.get(ref)).data() as Activation;
              const subRef = subscriptionRef(db, a.convId), sub = (await tx.get(subRef)).data() as Subscription;
              const sale = await tx.get(db.doc(`sales/${saleId}`));
              if (current.lease?.owner !== owner || current.lease.untilMs <= clock() || current.status !== 'reserved' || sale.exists
                || (current.approvedBy?.atMs ?? current.createdAtMs) > nowMs - 2 * 60 * 60_000) return false;
              const payment = await boundPayment(db, tx, current);
              await releaseSeat(db, tx, { seatHeld: current.seatTaken, track: current.plan.track });
              if (payment) tx.update(payment, releasedPayment);
              if (sub?.pendingActivationId === a.activationId) tx.update(subRef, { pendingActivationId: null, pendingActivationAwaiting: false, updatedAtMs: nowMs });
              tx.update(ref, { status: 'abandoned', lease: null, seatTaken: false, updatedAtMs: nowMs }); return true;
            });
            if (abandoned) return refused('abandoned');
          }
          return { status: 'pending', activationId: a.activationId, step: 'reserved' };
        }
        try {
          if (!deps.recordSale || a.priceEgp === null) throw new Error('sale_adapter_missing');
          const sale = await deps.recordSale({ saleId: saleId!, activationId: a.activationId, plan: a.plan, priceEgp: a.priceEgp,
            paymentMethod: a.paymentMethod, by: a.by, gatewayConversationId: a.gatewayConversationId, session: a.session });
          if (sale.saleId !== saleId) throw new Error('sale_id_mismatch');
        } catch (error) {
          sanadLog.warn('plans', 'Sale recording failed', { activationId: a.activationId });
          return { status: 'refused', reason: 'sale_failed', detail: error instanceof Error ? error.message : 'فشل تسجيل البيع' };
        }
      }
      if (saleId && !saleMatchesActivation((await db.doc(`sales/${saleId}`).get()).data(), a)) throw new ActivationEvidenceError('sale_mismatch');
      if (!await transition({ status: 'sale_recorded', saleId })) return refused('busy');
      a = { ...a, status: 'sale_recorded', saleId };
    }
    if (a.status === 'sale_recorded') {
      const subscribed = await db.runTransaction(async tx => {
        const current = (await tx.get(ref)).data() as Activation;
        const subRef = subscriptionRef(db, a.convId), sub = (await tx.get(subRef)).data() as Subscription;
        const waitRef = db.collection(SANAD_WAITLIST_COLLECTION).doc(a.convId), wait = await tx.get(waitRef);
        const gwRef = a.gatewayConversationId ? db.doc(`gateway_conversations/${a.gatewayConversationId}`) : null;
        const gw = gwRef ? (await tx.get(gwRef)).data() : null;
        if (current.lease?.owner !== owner || current.lease.untilMs <= clock()) return false;
        if (current.status !== 'sale_recorded') return false;
        if (!a.test && a.saleId !== `sanad_${a.activationId}`) throw new ActivationEvidenceError('sale_mismatch');
        if (!a.test && !saleMatchesActivation((await tx.get(db.doc(`sales/sanad_${a.activationId}`))).data(), a)) throw new ActivationEvidenceError('sale_mismatch');
        if (!sub) throw new ActivationEvidenceError('subscription_missing');
        if (sub.pendingActivationId !== a.activationId) throw new ActivationEvidenceError('subscription_changed');
        if (a.plan.returning && !await returningBuyerEligible(db, sub, a.gatewayConversationId, clock(), tx, a.activationId))
          throw new ActivationEvidenceError('returning_not_eligible');
        if (sub.periods.length >= MAX_PERIODS) throw new ActivationEvidenceError('period_limit');
        if ((sub.status === 'active') !== (a.kind === 'renewal')) throw new ActivationEvidenceError('subscription_changed');
        if (a.kind === 'renewal' && (sub.status !== 'active' || sub.track !== a.plan.track || sub.endsAtMs === null))
          throw new ActivationEvidenceError('invalid_renewal');
        if (sub.status === 'active' && sub.test !== a.test) throw new ActivationEvidenceError('test_mode_change');
        const next = applyPaidPeriod(sub, { activationId: a.activationId, plan: a.plan, priceEgp: a.priceEgp,
          kind: a.kind, nowMs: clock(), by: a.by.uid, test: a.test, target: a.guaranteeTarget });
        next.seatHeld ||= a.seatTaken;
        tx.set(subRef, next);
        if (wait.exists) tx.update(waitRef, { status: 'activated', updatedAtMs: nowMs });
        // A STOP received after reservation must keep its privacy/control barrier.
        if (gwRef && gw && !gw.optedOut && !gw.sanad?.stopped) {
          tx.update(gwRef, { sanad: { ...gw.sanad, owner: 'sanad', reason: 'activated', decidedBy: a.by.uid,
            sinceMs: nowMs, ...(!gw.sanad?.protected ? { protectionStartedAtMs: nowMs } : {}), seq: (typeof gw.sanad?.seq === 'number' ? gw.sanad.seq : 0) + 1, protected: true, handoff: null },
          ...(String(gw.escalationReason ?? '').startsWith('sanad:') ? { escalated: false, escalationReason: FieldValue.delete() } : {}) });
        }
        tx.update(ref, { status: 'subscribed', updatedAtMs: clock(), lease: { owner, untilMs: clock() + LEASE_MS } });
        return true;
      });
      if (!subscribed) return refused('busy');
      a = { ...a, status: 'subscribed' };
    }
    const sub = (await subscriptionRef(db, a.convId).get()).data() as Subscription;
    if (!sub) throw new ActivationEvidenceError('subscription_missing');
    if (sub.pendingActivationId !== a.activationId) throw new ActivationEvidenceError('subscription_changed');
    const transport = await subscriptionTransport(db, sub, deps.env ?? process.env, nowMs);
    // The entitlement is already committed. A conversation whose transport can no longer be resolved (deleted, no
    // phone or LID) would otherwise keep pendingActivationId forever and block expiry and every later activation:
    // after 2 h the saga finishes without the welcome turn.
    const unreachable = !transport && resumeOnly && startedAtMs <= nowMs - 2 * 60 * 60_000;
    if (!transport && !unreachable) return { status: 'pending', activationId: a.activationId, step: 'subscribed' };
    if (transport) {
      const turn = await runFunnelTurn({ ...deps, nowMs }, { ...transport, input: { kind: 'activated', activationId: a.activationId,
        by: a.by.uid, atMs: nowMs, renewal: a.kind === 'renewal', endsAtMs: awaitingFirstList(sub) ? null : sub.endsAtMs,
        ...(a.plan.trial ? { startsWithFirstList: true } : {}) } });
      if (turn.status !== 'ok') return { status: 'pending', activationId: a.activationId, step: 'subscribed' };
    } else sanadLog.warn('plans', 'Activation finished without a welcome turn', { activationId: a.activationId });
    const completed = await db.runTransaction(async tx => {
      const current = (await tx.get(ref)).data() as Activation;
      const subRef = subscriptionRef(db, a.convId), currentSub = (await tx.get(subRef)).data() as Subscription;
      if (current.lease?.owner !== owner || current.lease.untilMs <= clock() || current.status !== 'subscribed') return false;
      tx.update(ref, { status: 'done', lease: null, updatedAtMs: clock() });
      if (currentSub.pendingActivationId === a.activationId) tx.update(subRef, { pendingActivationId: null, pendingActivationAwaiting: false, updatedAtMs: clock() });
      return true;
    });
    return completed ? doneResult(deps, { ...a, status: 'done' }) : refused('busy');
  } catch (error) {
    if (!(error instanceof ActivationEvidenceError)) throw error;
    if (clock() - startedAtMs >= REVIEW_AGE_MS && await transition({ status: 'needs_review', reviewReason: error.message })) {
      await alertActivationReview(deps, a);
      return refused('activation_needs_review');
    }
    return refused(error.message);
  } finally { await unlock(); }
}
/** #107: the returning price needs an earlier paid period. #122: the trial needs there to be none. */
async function planEligibility(db: Firestore, plan: SanadPlan, sub: Subscription | undefined, gatewayConversationId: string | null,
  nowMs: number, tx: Transaction, activationId: string): Promise<'returning_not_eligible' | 'trial_used' | null> {
  if (!plan.returning && !plan.trial) return null;
  const paidBefore = await returningBuyerEligible(db, sub, gatewayConversationId, nowMs, tx, activationId);
  return plan.returning && !paidBefore ? 'returning_not_eligible' : plan.trial && paidBefore ? 'trial_used' : null;
}
export async function activateSanad(deps: ActivationDeps, req: ActivationRequest): Promise<ActivationResult> {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(req.activationKey) || !/^[A-Za-z0-9_-]{1,128}$/.test(req.convId)
    || !Number.isFinite(req.nowMs) || req.nowMs < 0 || !req.by.uid?.trim()
    || ![null, 'vodafone_cash', 'instapay', 'e_wallet', 'kashier', 'other'].includes(req.paymentMethod)) return refused('invalid_request');
  const identity = req.transport === 'gateway' ? req.gateway : req.sim;
  if (!identity || conversationIdFor(req.transport, identity.chatKey, deps.env) !== req.convId) return refused('invalid_identity');
  if (req.transport === 'sim' && (!req.sim || req.sim.chatKey !== simChatKey(req.sim.staffUid, req.sim.label)
    || req.sim.numberKey !== simNumberKey(req.sim.staffUid, req.sim.label))) return refused('invalid_identity');
  if (req.transport === 'gateway' && req.gateway?.chatKey !== req.gateway?.conversationId) return refused('invalid_identity');
  // Simulator and dry runtime can never create a sale, take a seat or acquire a guarantee.
  const runtime = deps.runtime ?? await getSanadRuntime(deps.env ?? process.env);
  const test = req.test || req.transport === 'sim' || runtime.dryRun || dogfoodMode(deps.env);
  await deliverExpiryTurn(deps, req.convId, req.nowMs);
  const activationId = activationIdFor(req.convId, req.activationKey), owner = randomUUID();
  const ref = deps.db.collection(SANAD_ACTIVATIONS_COLLECTION).doc(activationId);
  const reserved = await deps.db.runTransaction(async tx => {
    const old = (await tx.get(ref)).data() as Activation | undefined;
    if (old) {
      if (old.status === 'needs_review') return old;
      if (old.status === 'done') return old;
      if (old.status === 'abandoned') return old.abandonedReason ?? 'abandoned';
      if (old.status === 'awaiting_approval') {
        if (old.createdAtMs > req.nowMs - DAY_MS) return old;
        await lapseAwaitingApproval(deps, tx, old, req.nowMs); return 'approval_lapsed';
      }
      if (old.lease && old.lease.untilMs > req.nowMs) return 'busy';
      tx.update(ref, { lease: { owner, untilMs: req.nowMs + LEASE_MS }, updatedAtMs: req.nowMs }); return old;
    }
    const { config, valid } = await readSanadPlansWithStatus(deps.db, tx);
    if (!valid) return 'plans_config_invalid';
    const plan = config.plans.find(p => p.id === req.planId && p.active);
    if (!plan) return 'plan_unavailable';
    if (plan.priceEgp === null && !test) return 'price_unset';
    if (req.expected && (req.expected.priceEgp !== plan.priceEgp || req.expected.durationDays !== plan.durationDays
      || req.expected.test !== test)) return 'terms_changed';
    const subRef = subscriptionRef(deps.db, req.convId);
    const sub = (await tx.get(subRef)).data() as Subscription | undefined ?? emptySubscription({ convId: req.convId,
      transport: req.transport, gatewayConversationId: req.gateway?.conversationId ?? null, session: req.gateway?.session ?? null,
      sim: req.sim ? { staffUid: req.sim.staffUid, label: req.sim.label } : null, test }, req.nowMs);
    if (sub.pendingActivationId && sub.pendingActivationId !== activationId) return 'other_activation_pending';
    if (sub.expiryTurnPending) return 'busy';
    if (sub.periods.length >= MAX_PERIODS) return 'period_limit';
    const planRefusal = await planEligibility(deps.db, plan, sub, req.gateway?.conversationId ?? null, req.nowMs, tx, activationId);
    if (planRefusal) return planRefusal;
    const kind = sub.status === 'active' ? 'renewal' : 'new';
    if (kind === 'renewal' && sub.track !== plan.track) return 'track_change';
    if (kind === 'renewal' && sub.test !== test) return 'test_mode_change';
    let clientName: string | null = null;
    if (req.transport === 'gateway') {
      const gw = (await tx.get(deps.db.doc(`gateway_conversations/${req.gateway!.conversationId}`))).data();
      if (!gw || gw.optedOut || gw.sanad?.stopped) return 'stopped';
      clientName = gw.clientName ?? null;
      if (String(gw.channelNumberId ?? '') !== req.gateway!.session
        || gatewayIdentity(req.gateway!.conversationId, gw).numberKey !== req.gateway!.numberKey) return 'invalid_identity';
    }
    const payment = test ? null : await checkPayment(deps.db, tx, req.paymentId, activationId, plan.priceEgp, req.nowMs);
    if (typeof payment === 'string') return payment;
    const awaitingApproval = !test && req.isAdmin !== true;
    const seatTaken = !test && !awaitingApproval && kind === 'new';
    if (seatTaken) {
      const seatRef = deps.db.doc(`sanad_seats/${plan.track}`), held = heldSeats((await tx.get(seatRef)).data()?.held);
      const cap = config.seats[plan.track];
      if (cap !== null && held >= cap) return 'no_seat';
      tx.set(seatRef, { held: held + 1 });
    }
    if (payment) tx.update(payment, { isMatched: true, matchStatus: 'matched', matchedTaskId: `sanad_${activationId}`,
      matchedSanadActivationId: activationId, matchedAt: Timestamp.fromMillis(req.nowMs), matchedClientName: clientName,
      matchedFromScreenshot: false, matchedBy: req.by.uid });
    const activation: Activation = { activationId, paymentId: payment?.id ?? null, convId: req.convId, transport: req.transport,
      gatewayConversationId: req.gateway?.conversationId ?? null, session: req.gateway?.session ?? null,
      planId: plan.id, plan, priceEgp: plan.priceEgp, paymentMethod: req.paymentMethod, by: req.by, test, kind, seatTaken,
      status: awaitingApproval ? 'awaiting_approval' : 'reserved', saleId: null,
      approvedBy: !test && req.isAdmin === true ? { uid: req.by.uid, name: req.by.name, atMs: req.nowMs } : null,
      lease: awaitingApproval ? null : { owner, untilMs: req.nowMs + LEASE_MS },
      guaranteeTarget: config.guarantee.target[plan.track], createdAtMs: req.nowMs, updatedAtMs: req.nowMs };
    tx.create(ref, activation); tx.set(subRef, { ...sub, pendingActivationId: activationId,
      pendingActivationAwaiting: awaitingApproval, activationNotice: null, updatedAtMs: req.nowMs });
    return activation;
  });
  if (typeof reserved === 'string') return refused(reserved);
  if (reserved.status === 'done') return doneResult(deps, reserved);
  return continueActivation(deps, reserved, owner, req.nowMs, false);
}

/** The admin decision and seat reservation share a transaction, bound to the original activation. */
export async function reviewActivation(deps: ActivationDeps, activationId: string,
  opts: { decision: 'approve' | 'reject'; by: { uid: string; name: string | null; role: string }; nowMs: number }): Promise<ActivationResult> {
  if (opts.by.role !== 'admin') return refused('forbidden');
  if (!/^act_[a-f0-9]{40}$/.test(activationId) || !opts.by.uid?.trim()
    || !['approve', 'reject'].includes(opts.decision) || !Number.isFinite(opts.nowMs) || opts.nowMs < 0) return refused('invalid_request');
  const owner = randomUUID(), db = deps.db, ref = db.collection(SANAD_ACTIVATIONS_COLLECTION).doc(activationId);
  const result = await db.runTransaction(async tx => {
    const a = (await tx.get(ref)).data() as Activation | undefined;
    if (!a) return 'activation_not_found';
    if (a.by.uid === opts.by.uid) return 'self_approval';
    if (a.status === 'needs_review') return a;
    if (a.status === 'abandoned') return a;
    if (a.status === 'done') return opts.decision === 'approve' ? a : 'already_approved';
    if (a.lease && a.lease.untilMs > opts.nowMs) return 'busy';
    if (a.status !== 'awaiting_approval') {
      if (opts.decision !== 'approve' || !a.approvedBy) return 'already_approved';
      tx.update(ref, { lease: { owner, untilMs: opts.nowMs + LEASE_MS }, updatedAtMs: opts.nowMs });
      return a;
    }
    if (a.createdAtMs <= opts.nowMs - DAY_MS) return lapseAwaitingApproval(deps, tx, a, opts.nowMs);
    const subRef = subscriptionRef(db, a.convId), sub = (await tx.get(subRef)).data() as Subscription | undefined;
    const payment = await boundPayment(db, tx, a);
    if (opts.decision === 'reject') {
      if (payment) tx.update(payment, releasedPayment);
      // Awaiting requests have never taken a seat or applied a paid period.
      if (sub?.pendingActivationId === activationId) tx.update(subRef, { pendingActivationId: null, pendingActivationAwaiting: false, updatedAtMs: opts.nowMs });
      const rejected: Activation = { ...a, status: 'abandoned', lease: null, seatTaken: false, updatedAtMs: opts.nowMs,
        rejectedBy: { uid: opts.by.uid, name: opts.by.name, atMs: opts.nowMs } };
      tx.set(ref, rejected); return rejected;
    }
    if (a.paymentId && !payment) return 'payment_unlinked';
    if (!sub || (sub.status === 'active') !== (a.kind === 'renewal') || sub.expiryTurnPending
      || (a.kind === 'renewal' && (sub.track !== a.plan.track || sub.test !== a.test || sub.endsAtMs === null))) return 'subscription_changed';
    if (sub.pendingActivationId !== activationId) return 'other_activation_pending';
    if (sub.periods.length >= MAX_PERIODS) return 'period_limit';
    const gw = a.gatewayConversationId ? (await tx.get(db.doc(`gateway_conversations/${a.gatewayConversationId}`))).data() : null;
    if (!gw || gw.optedOut || gw.sanad?.stopped || gw.sanad?.stage === 'erased') return 'stopped';
    const { config, valid } = await readSanadPlansWithStatus(db, tx);
    if (!valid) return 'plans_config_invalid';
    const planRefusal = await planEligibility(db, a.plan, sub, a.gatewayConversationId, opts.nowMs, tx, activationId);
    if (planRefusal) return planRefusal;
    const seatTaken = a.kind === 'new';
    if (seatTaken) {
      const seatRef = db.doc(`sanad_seats/${a.plan.track}`), held = heldSeats((await tx.get(seatRef)).data()?.held);
      const cap = config.seats[a.plan.track];
      if (cap !== null && held >= cap) return 'no_seat';
      tx.set(seatRef, { held: held + 1 });
    }
    const approved: Activation = { ...a, status: 'reserved', seatTaken,
      approvedBy: { uid: opts.by.uid, name: opts.by.name, atMs: opts.nowMs },
      lease: { owner, untilMs: opts.nowMs + LEASE_MS }, updatedAtMs: opts.nowMs };
    tx.update(subRef, { pendingActivationAwaiting: false, updatedAtMs: opts.nowMs });
    tx.set(ref, approved); return approved;
  });
  if (typeof result === 'string') return refused(result);
  if (result.status === 'abandoned') return { status: 'abandoned', activationId,
    ...(result.abandonedReason ? { reason: result.abandonedReason } : {}) };
  if (result.status === 'done') return doneResult(deps, result);
  return continueActivation(deps, result, owner, opts.nowMs, false);
}
export async function resumeActivations(deps: ActivationDeps, opts: { nowMs: number; budgetMs: number }) {
  const started = Date.now(), counts = { done: 0, abandoned: 0, pending: 0 };
  const [reviews, awaiting, ...snapshots] = await Promise.all([
    deps.db.collection(SANAD_ACTIVATIONS_COLLECTION).where('status', '==', 'needs_review').limit(50).get(),
    // Reuse the existing status/createdAtMs descending index; only overdue requests enter this batch.
    deps.db.collection(SANAD_ACTIVATIONS_COLLECTION).where('status', '==', 'awaiting_approval')
      .where('createdAtMs', '<=', opts.nowMs - DAY_MS).orderBy('createdAtMs', 'desc').limit(50).get(),
    ...(['reserved', 'sale_recorded', 'subscribed'] as const).map(status =>
      deps.db.collection(SANAD_ACTIVATIONS_COLLECTION).where('status', '==', status)
        .where('updatedAtMs', '<', opts.nowMs - 120_000).orderBy('updatedAtMs').limit(50).get()),
  ]);
  for (const doc of reviews.docs) {
    if (Date.now() - started >= opts.budgetMs) break;
    await alertActivationReview(deps, doc.data() as Activation);
  }
  for (const doc of awaiting.docs) {
    if (Date.now() - started >= opts.budgetMs) break;
    const lapsed = await deps.db.runTransaction(async tx => {
      const a = (await tx.get(doc.ref)).data() as Activation | undefined;
      if (!a || a.status !== 'awaiting_approval' || a.createdAtMs > opts.nowMs - DAY_MS) return false;
      await lapseAwaitingApproval(deps, tx, a, opts.nowMs); return true;
    });
    if (lapsed) counts.abandoned++;
  }
  for (const doc of snapshots.flatMap(s => s.docs)) {
    if (Date.now() - started >= opts.budgetMs) break;
    const owner = randomUUID();
    const a = await deps.db.runTransaction(async tx => {
      const current = (await tx.get(doc.ref)).data() as Activation;
      if (!['reserved', 'sale_recorded', 'subscribed'].includes(current.status) || current.updatedAtMs >= opts.nowMs - 120_000
        || (current.lease && current.lease.untilMs > opts.nowMs)) return null;
      tx.update(doc.ref, { lease: { owner, untilMs: opts.nowMs + LEASE_MS } }); return current;
    });
    if (!a) continue;
    try {
      const result = await continueActivation(deps, a, owner, opts.nowMs, true);
      if (result.status === 'done') counts.done++;
      else if (result.status === 'refused' && result.reason === 'abandoned') counts.abandoned++;
      else counts.pending++;
    } catch { counts.pending++; sanadLog.warn('plans', 'Activation resume deferred', { activationId: a.activationId }); }
  }
  return counts;
}

/** An authenticated caller can retry one payment; cron resumption never initiates a new sale. */
export async function resumeActivation(deps: ActivationDeps, activationId: string,
  opts: { nowMs: number; recordSale?: ActivationDeps['recordSale'] }): Promise<ActivationResult> {
  if (!/^act_[a-f0-9]{40}$/.test(activationId) || !Number.isFinite(opts.nowMs) || opts.nowMs < 0) return refused('invalid_request');
  const owner = randomUUID(), ref = deps.db.collection(SANAD_ACTIVATIONS_COLLECTION).doc(activationId);
  const a = await deps.db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data() as Activation | undefined;
    if (!current) return 'activation_not_found';
    if (current.status === 'needs_review') return current;
    if (current.status === 'done') return current;
    if (current.status === 'abandoned') return current.abandonedReason ?? 'abandoned';
    if (current.status === 'awaiting_approval') {
      if (current.createdAtMs > opts.nowMs - DAY_MS) return current;
      await lapseAwaitingApproval(deps, tx, current, opts.nowMs); return 'approval_lapsed';
    }
    if (current.lease && current.lease.untilMs > opts.nowMs) return 'busy';
    tx.update(ref, { lease: { owner, untilMs: opts.nowMs + LEASE_MS }, updatedAtMs: opts.nowMs });
    return current;
  });
  if (typeof a === 'string') return refused(a);
  if (a.status === 'done') return doneResult(deps, a);
  // Only the sale recorder passed for THIS call may book the sale (the route passes none for anyone but the
  // original seller); never fall back to one bound to another operator.
  const recordSale = opts.recordSale;
  return continueActivation({ ...deps, recordSale }, a, owner, opts.nowMs, !recordSale);
}
