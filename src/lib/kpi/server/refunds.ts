import { orderStock } from '../../orders/server/inventory-store';
import { canTransition } from '../../orders/logic';
import { z } from 'zod';
import type { Firestore, DocumentData } from 'firebase-admin/firestore';
import { Timestamp } from 'firebase-admin/firestore';
import { businessStartOfDayMsForYmd } from '../../tz';
import { cycleBounds, cycleKeyFor, nextYmd } from '../cycle';
import { createRefundEvent, buildEvidenceId, providerOf } from '../../money/ledger';
import type { Operator } from '../../api-auth';

export const documentId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
export const refundSchema = z.object({
  targetId: documentId,
  targetType: z.enum(['task', 'order']),
  amount: z.number().finite().positive().refine(n => Math.abs(n * 100 - Math.round(n * 100)) < 1e-7, 'Use cents'),
  date: z.union([z.string().datetime({ offset: true }), z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(d => nextYmd(d, 0) === d, 'Invalid date')]),
  reason: z.string().trim().min(1).max(4000),
  method: z.string().trim().min(1).max(100),
  status: z.enum(['returned', 'refunded']).optional(),
});
export const voidRefundSchema = z.object({ id: documentId, reason: z.string().trim().min(1).max(4000) });
export function verifiedCollected(target: DocumentData, type: 'task' | 'order') {
  // *(verify in code: orders use collectedVerified; tasks have financialPaid plus paymentVerified/paymentVerificationStatus.)*
  // Unverified task amounts cannot fund a refund. Legacy records without proof fail closed.
  if (type === 'task' && target.paymentVerified !== true && target.paymentVerificationStatus !== 'approved') return 0;
  const amount = Number(type === 'order' ? target.collectedVerified : target.financialPaid);
  if (!Number.isFinite(amount) || amount < 0) throw new RangeError('Invalid verified collection');
  return amount;
}
export function validateRefundLimit(amount: number, collected: number, refunded: number) {
  if (amount <= 0 || !Number.isFinite(amount) || amount > collected - refunded + 1e-9) {
    throw new RangeError('Refund exceeds remaining verified collection');
  }
}
function assertAdmin(actor: Operator) {
  if (actor.role !== 'admin') throw new RangeError('Admin only');
}
export async function recordRefund(db: Firestore, raw: unknown, actor: Operator) {
  assertAdmin(actor);
  const input = refundSchema.parse(raw);
  const at = input.date.length === 10 ? new Date(businessStartOfDayMsForYmd(input.date)) : new Date(input.date);
  if (at.getTime() > Date.now()) throw new RangeError('Future refund date');
  const cycleKey = cycleKeyFor(at.getTime());
  cycleBounds(cycleKey);
  const ref = db.collection('refunds').doc();
  const targetRef = db.collection(input.targetType === 'task' ? 'tasks' : 'orders').doc(input.targetId);
  await db.runTransaction(async tx => {
    const target = (await tx.get(targetRef)).data();
    if (!target) throw new RangeError('Target not found');
    const existing = await tx.get(db.collection('refunds').where('targetType', '==', input.targetType).where('targetId', '==', input.targetId));
    const refunded = existing.docs.reduce((s, d) => s + (d.data().voided === true ? 0 : Number(d.data().amount)), 0);
    const collected = verifiedCollected(target, input.targetType);
    validateRefundLimit(input.amount, collected, refunded);
    if (input.status && (input.targetType !== 'order' || !canTransition(target.kind, target.status, input.status, input.reason))) throw new RangeError('Invalid refund status transition');
    const closerUid = String(input.targetType === 'task' ? target.moderatorId ?? '' : target.closerUid ?? '');
    let appliesToCycle = cycleKey;
    let kind = 'in_cycle';
    // Read deterministic statement roots in this transaction so approval cannot race routing.
    while (closerUid && (await tx.get(db.collection('payroll_statements').doc(appliesToCycle + '__' + closerUid))).data()?.approved === true) {
      kind = 'after_payroll';
      appliesToCycle = cycleKeyFor(cycleBounds(appliesToCycle).endMs);
    }
    const now = Timestamp.now();
    const stockPatch = input.status ? await orderStock(tx, target, input.targetId, input.status, actor, { db, at: now }) : {};
    const evidenceId = buildEvidenceId('refund', ref.id);
    // *(verify in code: createRefundEvent needs a MoneyEvent, not a persisted payment_evidence ID.)*
    // A dedicated evidence record documents this standalone aggregate-backed shadow refund.
    const { originalEventId: aggregateSourceId, ...event } = createRefundEvent({ id: buildEvidenceId('refund_source', ref.id), evidenceId, provider: providerOf(input.method), amount: collected, currency: 'EGP', reference: null, recordedAt: at }, input.amount);
    event.id = evidenceId;
    tx.create(ref, { ...input, at: Timestamp.fromDate(at), by: actor.uid, cycleKey, appliesToCycle, kind, closerUid, voided: false, moneyEventId: event.id, createdAt: now });
    tx.create(db.collection('payment_evidence').doc(evidenceId), { id: evidenceId, provider: event.provider, rawAmount: -input.amount, currency: 'EGP', reference: null, recordedAt: at, payload: { refundId: ref.id, targetId: input.targetId, targetType: input.targetType, method: input.method }, by: actor.uid });
    tx.create(db.collection('money_events').doc(event.id), { ...event, refundId: ref.id, targetId: input.targetId, targetType: input.targetType, by: actor.uid });
    // Serialize competing refunds on the target, even when the refunds query was empty.
    tx.update(targetRef, { ...stockPatch, refundedAmount: refunded + input.amount, refundRevision: Number(target.refundRevision ?? 0) + 1, updatedAt: now, ...(input.status ? { status: input.status, [input.status]: { by: actor.uid, at: now, reason: input.reason } } : {}) });
    if (input.status) tx.create(targetRef.collection('events').doc(), { type: 'refund', from: target.status, to: input.status, by: actor.uid, at: now, reason: input.reason, amount: input.amount, refundId: ref.id });
    tx.create(db.collection('audit_log').doc(), { action: 'refund.record', actorUid: actor.uid, targetCollection: 'refunds', targetId: ref.id, reason: input.reason, after: { amount: input.amount, cycleKey, appliesToCycle, kind }, at: now });
  });
  return { ok: true, id: ref.id };
}
export async function voidRefund(db: Firestore, raw: unknown, actor: Operator) {
  assertAdmin(actor);
  const input = voidRefundSchema.parse(raw);
  const ref = db.collection('refunds').doc(input.id);
  return db.runTransaction(async tx => {
    const refund = (await tx.get(ref)).data();
    if (!refund) throw new RangeError('Refund not found');
    if (refund.voided === true) return { ok: true, alreadyVoided: true };
    const event = (await tx.get(db.collection('money_events').doc(refund.moneyEventId))).data();
    if (!event || event.amount !== -refund.amount) throw new RangeError('Refund shadow missing');
    const targetRef = db.collection(refund.targetType === 'task' ? 'tasks' : 'orders').doc(refund.targetId);
    const target = (await tx.get(targetRef)).data();
    const now = Timestamp.now();
    const reversalId = buildEvidenceId('refund_void', input.id);
    tx.update(ref, { voided: true, voidReason: input.reason, voidedBy: actor.uid, voidedAt: now, reversalEventId: reversalId });
    tx.create(db.collection('money_events').doc(reversalId), { ...event, id: reversalId, amount: refund.amount, originalEventId: refund.moneyEventId, recordedAt: now, by: actor.uid, reversal: true });
    if (target) tx.update(targetRef, { refundedAmount: Math.max(0, Number(target.refundedAmount ?? 0) - refund.amount), refundRevision: Number(target.refundRevision ?? 0) + 1, updatedAt: now });
    tx.create(db.collection('audit_log').doc(), { action: 'refund.void', actorUid: actor.uid, targetCollection: 'refunds', targetId: input.id, reason: input.reason, before: { voided: false }, after: { voided: true }, at: now });
    return { ok: true, alreadyVoided: false };
  });
}

export function classifyRefunds(refunds: DocumentData[], approved: DocumentData[]) {
  let inCycle = 0;
  let afterPayroll = 0;
  for (const r of refunds) {
    if (r.voided === true) continue;
    const paidPreviously = approved.some(d => d.snapshot?.sales?.some((sale: DocumentData) => sale.counted && sale.amount > 0 && sale.id === r.targetId && sale.source === (r.targetType === 'task' ? 'tasks' : 'orders')));
    if (r.kind === 'after_payroll' || paidPreviously) afterPayroll += r.amount;
    else inCycle += r.amount;
  }
  return { inCycle, afterPayroll };
}
