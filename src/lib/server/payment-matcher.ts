import { shadowReceipt } from '@/lib/money/server/receipt';
// Server-side (Admin SDK) auto-matcher for incoming payment SMS.
//
// Model = "anchor + evidence + gate" (NOT a screenshot-first chain):
//  - ANCHOR: candidate OPEN tasks (paymentStatus unpaid/partial) whose expected
//    amount matches the payment (financialTotal OR remaining, within tolerance).
//  - EVIDENCE → CONFIDENCE: payer-phone exact match = the only HARD signal (40),
//    amount match (35), name overlap (soft, ≤15), recency (10).
//  - GATE: auto-CONFIRM (apply to the task + open the delivery gate) ONLY with a
//    hard signal, a single hard candidate, and a clear lead — owner's decision:
//    "auto-confirm only on a strong signal". Everything else is CLAIMED → routed
//    to one-click human approval, never auto-applied.
//
// Idempotency: the 12-digit transaction reference is added to the task's
// appliedPaymentRefs; the apply is clamped to the remaining balance so even a
// cross-source double-apply (SMS + WhatsApp screenshot of the same payment)
// cannot overpay. Never throws into the ingest path (caller wraps it).

import { Firestore, Timestamp, FieldValue } from 'firebase-admin/firestore';
import { samePayerPhone, nameSimilarity } from '@/lib/payment-sms-parse';

export interface IncomingPayment {
  extractedAmount: number | null;
  payerPhone?: string | null;
  senderName?: string | null;
  reference?: string | null;
  receivedAt?: { toMillis?: () => number } | null;
}

export type MatchDecision = 'confirmed' | 'claimed' | 'none';
export interface MatchResult {
  decision: MatchDecision;
  taskId: string | null;
  confidence: number;
  reasons: string[];
  ambiguous?: boolean;
}

const amountTol = (amount: number) => Math.max(1, amount * 0.005); // 0.5% or 1 EGP
const CONFIRM_MIN_SCORE = 75;

export async function runAutoMatch(
  db: Firestore,
  paymentId: string,
  payment: IncomingPayment,
): Promise<MatchResult> {
  const amount = Number(payment.extractedAmount) || 0;
  if (amount <= 0) return { decision: 'none', taskId: null, confidence: 0, reasons: ['no-amount'] };

  // Candidate OPEN tasks. Bounded by business volume; amount-filtered in JS.
  const snap = await db.collection('tasks').where('paymentStatus', 'in', ['unpaid', 'partial']).get();
  const tol = amountTol(amount);
  const payMs = payment.receivedAt?.toMillis?.() ?? Date.now();

  type Cand = { taskId: string; clientName: string; score: number; hard: boolean; reasons: string[] };
  const cands: Cand[] = [];

  for (const doc of snap.docs) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const t = doc.data() as any;
    const total = Number(t.financialTotal) || 0;
    const remaining = total - (Number(t.financialPaid) || 0);
    const matchesTotal = total > 0 && Math.abs(amount - total) <= tol;
    const matchesRemaining = remaining > 0 && Math.abs(amount - remaining) <= tol;
    if (!matchesTotal && !matchesRemaining) continue;

    let score = 35; // amount matched
    let hard = false;
    const reasons: string[] = ['amount'];

    if (payment.payerPhone && t.clientPhone && samePayerPhone(payment.payerPhone, t.clientPhone)) {
      score += 40;
      hard = true;
      reasons.push('payer-phone');
    }
    const sim = nameSimilarity(payment.senderName, t.clientName);
    if (sim >= 0.5) {
      score += Math.round(sim * 15);
      reasons.push('name');
    }
    const createdMs = t.createdAt?.toMillis?.() ?? 0;
    if (createdMs && payMs - createdMs <= 10 * 24 * 60 * 60 * 1000 && payMs - createdMs >= -60 * 60 * 1000) {
      score += 10;
      reasons.push('recent');
    }

    cands.push({ taskId: doc.id, clientName: t.clientName || '', score, hard, reasons });
  }

  if (cands.length === 0) return { decision: 'none', taskId: null, confidence: 0, reasons: ['no-candidate'] };
  cands.sort((a, b) => b.score - a.score);
  const best = cands[0];
  const second = cands[1];
  const hardCands = cands.filter((c) => c.hard);

  // CONFIRM: hard signal + single hard candidate + clear score. Else CLAIM.
  if (best.hard && hardCands.length === 1 && best.score >= CONFIRM_MIN_SCORE) {
    await applyConfirmedPayment(db, paymentId, payment, best.taskId, best.clientName, best.score, best.reasons);
    return { decision: 'confirmed', taskId: best.taskId, confidence: best.score, reasons: best.reasons };
  }

  const ambiguous = !(cands.length === 1 || (second && best.score - second.score >= 20));
  await markClaimed(
    db,
    paymentId,
    ambiguous ? null : best.taskId,
    ambiguous ? null : best.clientName,
    best.score,
    ambiguous ? ['ambiguous', ...best.reasons] : best.reasons,
  );
  return { decision: 'claimed', taskId: ambiguous ? null : best.taskId, confidence: best.score, reasons: best.reasons, ambiguous };
}

async function applyConfirmedPayment(
  db: Firestore,
  paymentId: string,
  payment: IncomingPayment,
  taskId: string,
  clientName: string,
  confidence: number,
  reasons: string[],
): Promise<void> {
  const taskRef = db.collection('tasks').doc(taskId);
  const payRef = db.collection('sms_payments').doc(paymentId);
  const now = Timestamp.now();
  const amount = Number(payment.extractedAmount) || 0;
  const ref = payment.reference || null;

  const applied = await db.runTransaction(async (tx) => {
    const [tSnap, pSnap] = await Promise.all([tx.get(taskRef), tx.get(payRef)]);
    if (!tSnap.exists) return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const t = tSnap.data() as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const p = (pSnap.data() as any) || {};
    if (p.matchStatus === 'confirmed' || p.isMatched === true) return; // already applied
    if (p.voided === true) return; // voided by a manager (kept as evidence) — never credits money

    const total = Number(t.financialTotal) || 0;
    const paid = Number(t.financialPaid) || 0;
    const remaining = total - paid;
    const appliedRefs: string[] = Array.isArray(t.appliedPaymentRefs) ? t.appliedPaymentRefs : [];
    const alreadyApplied = ref ? appliedRefs.includes(ref) : false;
    const applyAmount = alreadyApplied ? 0 : Math.max(0, Math.min(amount, remaining));

    if (applyAmount > 0) {
      const newPaid = paid + applyAmount;
      const newRemaining = total - newPaid;
      const paymentStatus = newRemaining <= amountTol(total || 1) ? 'paid' : newPaid > 0 ? 'partial' : 'unpaid';
      tx.update(taskRef, {
        financialPaid: newPaid,
        financialRemaining: newRemaining,
        paymentStatus,
        lastPaymentSource: 'sms-auto',
        ...(ref ? { appliedPaymentRefs: FieldValue.arrayUnion(ref) } : {}),
        updatedAt: now,
      });
    }

    tx.update(payRef, {
      isMatched: true,
      matchStatus: 'confirmed',
      matchedTaskId: taskId,
      matchedClientName: clientName || null,
      matchedAt: now,
      matchConfidence: confidence,
      matchReasons: reasons,
    });
    return applyAmount;
  });
  if (applied !== undefined) await shadowReceipt(db, { source: paymentId.startsWith('kashier_') ? 'kashier' : 'sms', sourceId: paymentId.startsWith('kashier_') ? paymentId.slice(8) : paymentId, amount, allocatedAmount: applied, reference: ref, provider: paymentId.startsWith('kashier_') ? 'kashier' : 'vodafone', target: { type: 'task', id: taskId }, actor: 'system:sms-auto', payload: payment });
}

async function markClaimed(
  db: Firestore,
  paymentId: string,
  taskId: string | null,
  clientName: string | null,
  confidence: number,
  reasons: string[],
): Promise<void> {
  // isMatched stays false (still needs a human) — candidate stored separately.
  const ref = db.collection('sms_payments').doc(paymentId);
  await db.runTransaction(async tx => {
    const payment = (await tx.get(ref)).data();
    if (!payment || payment.isMatched || payment.voided) return;
    tx.update(ref, { matchStatus: 'claimed', claimedTaskId: taskId, claimedClientName: clientName,
      matchConfidence: confidence, matchReasons: reasons });
  });
}
