// Pure extractors for the NEW matching signals on an incoming payment SMS — the
// stable transaction reference (idempotency + matching key) and the PAYER's phone
// (Vodafone Cash → strongest identity signal). Kept separate from the ingest
// route's existing amount/currency/name extractors so their behavior is unchanged.
//
// Real samples this is built against (owner-provided):
//   InstaPay/bank: "تم إضافة تحويل لحظي لحسابكم رقم 0180 بمبلغ 200.00 جم من
//                   احمد محمد لبيب مطاوع رقم مرجعي 485363134092 يوم 06-12 ..."
//   Vodafone Cash: "تم استلام مبلغ 250 جنيه من رقم 01062343536 المسجل بإسم
//                   Ahmed K ALGHRABLY على رقم محفظتك 01065236963. ...
//                   رقم العملية: 020787476926"

export type PaymentProvider = 'vodafone' | 'instapay' | 'bank' | 'kashier' | 'other';

export function detectProvider(sender?: string | null, message?: string | null): PaymentProvider {
  const s = `${sender || ''} ${message || ''}`.toLowerCase();
  if (s.includes('vf-cash') || s.includes('vodafone') || s.includes('فودافون') || s.includes('محفظتك')) return 'vodafone';
  if (s.includes('instapay') || s.includes('انستا') || s.includes('تحويل لحظي')) return 'instapay';
  if (s.includes('bank') || s.includes('بنك') || s.includes('حسابكم')) return 'bank';
  return 'other';
}

/** Stable transaction reference: "رقم مرجعي 485363134092" (bank/InstaPay) or
 *  "رقم العملية: 020787476926" (Vodafone). The idempotency + matching key. */
export function extractReference(message: string): string | null {
  if (!message) return null;
  const ar = message.match(/رقم\s*(?:مرجعي|العملية|المرجع)\s*:?\s*(\d{6,})/);
  if (ar) return ar[1];
  const en = message.match(/(?:ref(?:erence)?|txn|transaction)\s*(?:no\.?|number|#|:)?\s*(\d{6,})/i);
  return en ? en[1] : null;
}

/** Normalize an Egyptian phone to a 0-prefixed 11-digit form (best effort). */
export function normalizeEgPhone(phone?: string | null): string {
  let c = String(phone || '').replace(/[^0-9]/g, '');
  if (c.startsWith('0020')) c = c.slice(3);
  else if (c.startsWith('20') && c.length === 12) c = '0' + c.slice(2);
  if (!c.startsWith('0') && c.length === 10) c = '0' + c;
  return c;
}

/** The PAYER's phone — Vodafone "من رقم 01062343536 المسجل بإسم ...". The receiver
 *  ("محفظتك"/"حسابكم") is deliberately NOT captured. Bank SMS have no payer phone. */
export function extractPayerPhone(message: string): string | null {
  if (!message) return null;
  // Require the "المسجل" / wallet context right after so we don't grab the receiver.
  const m = message.match(/من\s*رقم\s*(01\d{9})(?=\s*(?:المسجل|بإسم|باسم|على))/);
  if (m) return normalizeEgPhone(m[1]);
  const m2 = message.match(/من\s*رقم\s*(01\d{9})/);
  return m2 ? normalizeEgPhone(m2[1]) : null;
}

/** True when two Egyptian phones are the same number (compares the last 10 digits,
 *  tolerating 0 / 20 / 0020 prefixes and spacing). */
export function samePayerPhone(a?: string | null, b?: string | null): boolean {
  const ta = normalizeEgPhone(a).slice(-10);
  const tb = normalizeEgPhone(b).slice(-10);
  return ta.length === 10 && ta === tb;
}

/** Token-overlap name similarity (0..1) — a SOFT signal only (never a hard match). */
export function nameSimilarity(a?: string | null, b?: string | null): number {
  const norm = (s: string) =>
    s.toLowerCase().replace(/[^؀-ۿa-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const wa = norm(String(a || '')).split(' ').filter((w) => w.length >= 2);
  const wb = norm(String(b || '')).split(' ').filter((w) => w.length >= 2);
  if (!wa.length || !wb.length) return 0;
  const setB = new Set(wb);
  const common = wa.filter((w) => setB.has(w)).length;
  return common / Math.max(wa.length, wb.length);
}
