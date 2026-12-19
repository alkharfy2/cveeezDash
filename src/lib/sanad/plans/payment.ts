import { Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';

const WINDOW_MS = 72 * 60 * 60_000;
const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(id);
const isEgp = (currency: unknown) => currency == null || /^(EGP|LE|جم|ج\.م\.?|جنيه|جنيه مصري)$/i.test(String(currency).trim());
const receivedMs = (value: unknown) => value instanceof Timestamp ? value.toMillis() : NaN;

export async function checkPayment(db: Firestore, tx: Transaction, id: string | null, activationId: string,
  price: number | null, nowMs: number) {
  if (!validId(id)) return 'payment_required';
  const ref = db.collection('sms_payments').doc(id);
  const p = (await tx.get(ref)).data();
  if (!p) return 'payment_not_found';
  if (p.voided === true) return 'payment_voided';
  if (p.isMatched === true && p.matchedTaskId !== `sanad_${activationId}`) return 'payment_already_linked';
  if (Number(p.extractedAmount) !== price || !isEgp(p.currency)) return 'payment_amount_mismatch';
  if (!(receivedMs(p.receivedAt) >= nowMs - WINDOW_MS)) return 'payment_too_old';
  return ref;
}

export async function availablePayments(db: Firestore, prices: ReadonlySet<number>, nowMs: number) {
  const query = db.collection('sms_payments').where('isMatched', '==', false)
    .where('receivedAt', '>=', Timestamp.fromMillis(nowMs - WINDOW_MS)).orderBy('receivedAt', 'desc')
    .select('extractedAmount', 'currency', 'receivedAt', 'voided', 'provider', 'senderName', 'payerPhone', 'reference');
  const payments = [];
  const field = (value: unknown) => typeof value === 'string' ? value : null;
  // Page until 30 eligible receipts, even when newer payments belong to other products.
  let page = await query.limit(60).get();
  while (page.size) {
    for (const doc of page.docs) {
      const p = doc.data(), amountEgp = Number(p.extractedAmount), receivedAtMs = receivedMs(p.receivedAt);
      if (!validId(doc.id) || p.voided === true || !isEgp(p.currency) || !prices.has(amountEgp) || !Number.isFinite(receivedAtMs)) continue;
      const phone = field(p.payerPhone)?.replace(/\D/g, '');
      payments.push({ id: doc.id, amountEgp, receivedAtMs, provider: field(p.provider), senderName: field(p.senderName),
        payerPhoneLast4: phone && phone.length > 4 ? phone.slice(-4) : null, reference: field(p.reference) });
      if (payments.length === 30) return payments;
    }
    if (page.size < 60) break;
    page = await query.startAfter(page.docs.at(-1)!).limit(60).get();
  }
  return payments;
}
