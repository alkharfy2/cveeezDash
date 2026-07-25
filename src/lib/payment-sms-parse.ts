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
 *  ("محفظتك"/"حسابكم") is deliberately NOT captured. Bank SMS have no payer phone.
 *
 *  Vodafone ships TWO layouts and both must work:
 *    old: "من رقم 01062343536 المسجل بإسم ..."
 *    new: "من 01288611606؛ المسجل بإسم ..."   (no "رقم", Arabic semicolon, ~Jul-2026)
 *  "رقم" is optional, but the "المسجل/بإسم/على" context stays REQUIRED — that is what
 *  keeps us off the receiver wallet ("على رقم محفظتك 01029010778"). */
export function extractPayerPhone(message: string): string | null {
  if (!message) return null;
  const m = message.match(/من\s*(?:رقم\s*)?(01\d{9})\s*[؛;,.]?\s*(?=(?:المسجل|بإسم|باسم|على))/);
  if (m) return normalizeEgPhone(m[1]);
  const m2 = message.match(/من\s*(?:رقم\s*)?(01\d{9})/);
  return m2 ? normalizeEgPhone(m2[1]) : null;
}

// ── Amount ───────────────────────────────────────────────────────────────────
// The integer part is UNBOUNDED. The previous `\d{1,3}(?:[,،]\d{3})*` only reached
// past 3 digits when the SMS carried thousands separators — and Vodafone/Al-Ahly
// send none, so every 4+ digit transfer was silently clipped to its first 3 digits
// ("مبلغ 5000" → 500, "بمبلغ 12000.00" → 120), under-recording real money.
// Separator form is tried FIRST so "1,234" is not cut at "1".
const NUM = String.raw`(\d{1,3}(?:[,،]\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)`;

const AMOUNT_PATTERNS: RegExp[] = [
  // InstaPay / CIB
  new RegExp(String.raw`(?:تم إضافة|تم استلام|received|credited|deposited)\s*(?:مبلغ)?\s*${NUM}\s*(?:EGP|جنيه|جم|ج\.م|LE)?`, 'i'),
  // Vodafone Cash
  new RegExp(String.raw`(?:تم تحويل|تم استلام|received)\s*${NUM}\s*(?:EGP|جنيه|جم|ج\.م)?`, 'i'),
  // Generic "<amount> <currency>" — "جم" is the token Bank-AlAhly actually sends.
  new RegExp(String.raw`${NUM}\s*(?:EGP|جنيه|جم|ج\.م|LE)`, 'i'),
  // Amount introduced by "مبلغ" / "بمبلغ"
  new RegExp(String.raw`مبلغ\s*${NUM}`, 'i'),
  new RegExp(String.raw`EGP\s*${NUM}`, 'i'),
  new RegExp(String.raw`Amount:\s*${NUM}`, 'i'),
];

/** The credited amount in EGP, or null when nothing parses. */
export function extractAmount(message: string): number | null {
  if (!message) return null;
  for (const pattern of AMOUNT_PATTERNS) {
    const match = message.match(pattern);
    if (match && match[1]) {
      const amount = parseFloat(match[1].replace(/[,،]/g, ''));
      if (!isNaN(amount) && amount > 0) return amount;
    }
  }
  return null;
}

// ── Sender name ──────────────────────────────────────────────────────────────
// Labels that sit right AFTER the payer name and must never become part of it.
const NAME_STOP = String.raw`رقم\s*مرجعي|رقم\s*العملية|على\s*رقم|رصيدك|رصيد|بتاريخ|يوم|المسجل`;

const SENDER_NAME_PATTERNS: RegExp[] = [
  // Vodafone: "المسجل بإسم Ahmed K ALGHRABLY على رقم محفظتك 01065236963."
  // Stops at "على رقم" — the old rule only stopped at "رصيدك", which never sits
  // next to the name, so this branch failed and Vodafone names came back null.
  // MUST stay ahead of the bank rule below: on a Vodafone SMS the bank rule would
  // otherwise swallow "المسجل بإسم" into the name.
  new RegExp(String.raw`المسجل\s*(?:بإسم|باسم|بأسم)\s+([A-Za-z؀-ۿ\s.]{3,60}?)\s*(?:${NAME_STOP}|$)`, 'i'),
  // Bank / InstaPay: "... من احمد محمد لبيب مطاوع رقم مرجعي 485363134092 يوم ..."
  // Anchored on the trailing label so the label never lands inside the name.
  new RegExp(String.raw`(?:من|from)\s+([^\d\n\r]{3,60}?)\s*(?:${NAME_STOP})`, 'i'),
  /registered\s+(?:as|name)\s+([A-Za-z\s.]+?)(?:\s*(?:balance|current|$))/i,
  /Cash[- ]?in\s+[\d,.]+\s*(?:EGP|جنيه)?\s*from\s+([A-Za-z؀-ۿ\s]{3,50}?)(?:\s*(?:\d|Ref|ref|TX|$))/i,
  /(?:تم استلام|استلمت)\s*[\d,.]+\s*(?:جنيه|EGP|ج\.م)?\s*(?:من)\s+([^\d\n\r]{3,50})/i,
  /(?:received|Received)\s+[\d,.]+\s*(?:EGP|جنيه)?\s*from\s+([A-Za-z؀-ۿ\s]{3,50}?)(?:\s*(?:\d|Ref|$))/i,
  /(?:تحويل|transfer)\s+(?:من|from)\s+([^\d\n\r]{3,50}?)(?:\s*(?:بمبلغ|مبلغ|amount|$))/i,
  /(?:من|from|sender)[\s:]+([A-Za-z؀-ۿ\s]{3,50}?)(?:\s*(?:\n|\r|$|بمبلغ|مبلغ|amount|\d))/i,
  /(?:اسم المرسل|sender name|المرسل)[\s:]+([^\d\n\r]{3,50}?)(?:\s*(?:\n|\r|$))/i,
  /(?:من حساب|from account)\s+([^\d\n\r]{3,50}?)(?:\s*(?:رقم|إلى|$))/i,
  /from\s+([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){1,3})/,
];

// Safety net: strip a label that survived inside the capture, plus Arabic
// punctuation ("؛" is inside the Arabic block and so passes the letter filter).
const TRAILING_LABEL = new RegExp(String.raw`\s*(?:${NAME_STOP})\s*$`);

/** The PAYER's display name, or null. Never carries a label such as "رقم مرجعي". */
export function extractSenderName(message: string): string | null {
  if (!message) return null;

  for (const pattern of SENDER_NAME_PATTERNS) {
    const match = message.match(pattern);
    if (!match || !match[1]) continue;

    let name = match[1]
      .trim()
      .replace(/[\d]/g, '')
      .replace(/[^؀-ۿa-zA-Z\s]/g, ' ') // drop "؛" / "." / ":" etc.
      .replace(/[؛،]/g, ' ')           // Arabic semicolon + comma
      .replace(/\s+/g, ' ')
      .trim();
    name = name.replace(TRAILING_LABEL, '').trim();

    if (name.length >= 5 || name.split(' ').length >= 2) return name;
  }

  return null;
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
