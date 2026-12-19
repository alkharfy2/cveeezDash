import { shadowReceipt } from '@/lib/money/server/receipt';
// Kashier server-side payment webhook (online card / e-wallet gateway).
//
// Kashier posts a JSON body { event, data } on every transaction and signs it
// with HMAC-SHA256 over the *signatureKeys* of the payload, keyed with the
// PAYMENT API KEY (NOT the iframe/secret key — that one is for the checkout
// data-hash). The computed hash is compared to the `x-kashier-signature` header.
// Ref: https://developers.kashier.io/payment/webhook/
//
// On a verified SUCCESS we write the transaction into the SAME `sms_payments`
// collection the verification page reads (provider:'kashier'), so it shows up
// next to bank/wallet SMS and flows through the same auto-matcher. Idempotency
// is the Kashier transactionId (deterministic doc id), so retries can't double-add.

import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { runAutoMatch } from '@/lib/server/payment-matcher';
import { normalizeEgPhone } from '@/lib/payment-sms-parse';

export const runtime = 'nodejs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type KashierData = Record<string, any>;

/** strict-uri-encode parity with the `query-string` lib Kashier uses in its docs. */
function strictEncode(s: string): string {
  return encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

/**
 * Build the candidate signature payloads from data + signatureKeys (sorted
 * alphabetically, as the docs do). We try a few encodings because the exact
 * query-string serialization is the classic Kashier-integration footgun;
 * accepting any match is safe (every candidate still requires the secret key).
 */
function signatureCandidates(data: KashierData, keys: string[]): string[] {
  const sorted = [...keys].sort();
  const strict: string[] = [];
  const enc: string[] = [];
  const raw: string[] = [];
  for (const k of sorted) {
    const v = data[k];
    if (v === undefined || v === null) continue;
    const val = String(v);
    strict.push(`${strictEncode(k)}=${strictEncode(val)}`);
    enc.push(`${encodeURIComponent(k)}=${encodeURIComponent(val)}`);
    raw.push(`${k}=${val}`);
  }
  return [strict.join('&'), enc.join('&'), raw.join('&')];
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  } catch {
    return false;
  }
}

function verifySignature(data: KashierData, received: string, apiKey: string): boolean {
  const keys: string[] = Array.isArray(data?.signatureKeys) ? data.signatureKeys : [];
  if (!keys.length || !received) return false;
  const got = received.trim().toLowerCase();
  for (const payload of signatureCandidates(data, keys)) {
    const expected = crypto.createHmac('sha256', apiKey).update(payload).digest('hex');
    if (timingSafeEqualHex(got, expected.toLowerCase())) return true;
  }
  return false;
}

/** Best-effort payer phone — only if the merchant passed it through in metaData/customer. */
function extractPayerPhone(data: KashierData): string | null {
  const meta = data.metaData || data.metadata || {};
  const candidate =
    meta.phone || meta.customerPhone || meta.mobile || data.customer?.phone || data.customer?.mobile;
  if (!candidate) return null;
  const norm = normalizeEgPhone(String(candidate));
  return /^01\d{9}$/.test(norm) ? norm : null;
}

/** Best-effort customer name from metaData or the card holder. */
function extractCustomerName(data: KashierData): string | null {
  const meta = data.metaData || data.metadata || {};
  const name =
    meta.customerName ||
    meta.name ||
    data.customer?.name ||
    data.sourceOfFunds?.cardInfo?.cardHolderName ||
    data.card?.cardInfo?.cardHolderName ||
    null;
  const trimmed = name ? String(name).trim() : '';
  return trimmed.length >= 2 ? trimmed : null;
}

export async function POST(request: NextRequest) {
  const limited = rateLimit(getClientIp(request), { maxRequests: 60, windowMs: 60_000 });
  if (limited) return limited;

  const apiKey = process.env.KASHIER_PAYMENT_API_KEY?.trim();
  if (!apiKey) {
    console.error('[kashier-webhook] KASHIER_PAYMENT_API_KEY not configured');
    return NextResponse.json({ success: false, error: 'Not configured' }, { status: 503 });
  }

  let body: { event?: string; platform?: string; data?: KashierData };
  const rawText = await request.text();
  try {
    body = JSON.parse(rawText);
  } catch {
    // Shape only — never the content (a real payload carries card/payer data).
    console.error('[kashier-webhook] invalid JSON', {
      contentType: request.headers.get('content-type'), bytes: rawText.length, head: rawText.slice(0, 40),
    });
    return NextResponse.json({ success: false, error: 'Invalid JSON' }, { status: 400 });
  }

  const data = body?.data;
  if (!data || typeof data !== 'object') {
    console.error('[kashier-webhook] missing data', {
      contentType: request.headers.get('content-type'), topLevelKeys: Object.keys(body || {}),
      event: (body as { event?: string })?.event, hasSignatureHeader: request.headers.has('x-kashier-signature'),
    });
    return NextResponse.json({ success: false, error: 'Missing data' }, { status: 400 });
  }

  // 1) Verify the HMAC signature — reject anything we can't authenticate.
  const received = request.headers.get('x-kashier-signature') || '';
  const signatureVerified = verifySignature(data, received, apiKey);
  // ── Interim path (17-Sep-2026): Kashier's real deliveries do NOT verify ─────
  // Every one of the merchant's 15 live Payment API keys, both secret keys, and
  // ~45,000 serialization variants (docs algorithm, PHP package algorithm,
  // whole-body, alternate field values) fail against the MACs of two real
  // deliveries (TX-31202773717, TX-31202773723). Until Kashier support explains
  // which key signs this account's webhooks, a delivery that arrives from
  // Kashier's own egress (KASHIER_TRUSTED_IPS) is still recorded — but flagged
  // `signatureVerified: false` and NEVER auto-matched, so it lands in the
  // human review queue instead of vanishing. Anything from elsewhere stays 401.
  const clientIp = getClientIp(request);
  // OFF unless the owner sets KASHIER_TRUSTED_IPS on the server (Kashier's egress seen so far: 41.33.99.54).
  const trustedIps = (process.env.KASHIER_TRUSTED_IPS || '').split(',').map((x) => x.trim()).filter(Boolean);
  const fromTrustedSource = !signatureVerified && trustedIps.includes(clientIp) && body.platform === 'kashier';
  if (fromTrustedSource) {
    console.warn('[kashier-webhook] signature failed but delivery came from a trusted Kashier IP — recording UNVERIFIED', { event: body.event, txn: data.transactionId, status: data.status, clientIp });
  }
  if (!signatureVerified && !fromTrustedSource) {
    // This integration has NEVER ingested a payment (0 docs since it shipped), so
    // a mismatch is as likely to be our serialization as their key. Log what is
    // needed to tell the two apart without leaking either secret: which fields
    // they signed, how each candidate hashes (prefix only), how their signature
    // starts, and the field shapes — enough to reproduce with a portal test.
    const keys: string[] = Array.isArray(data.signatureKeys) ? data.signatureKeys : [];
    const candidates = signatureCandidates(data, keys).map((p, i) =>
      `${['strict', 'encoded', 'raw'][i]}:${crypto.createHmac('sha256', apiKey).update(p).digest('hex').slice(0, 8)}`);
    console.error('[kashier-webhook] invalid signature', {
      event: body.event, txn: data.transactionId, status: data.status,
      signatureKeys: keys,
      fieldShapes: Object.fromEntries(keys.map((k) => [k, data[k] === undefined ? 'undefined' : `${typeof data[k]}:${String(data[k]).length}`])),
      // The signed fields are order/transaction metadata (never card or payer
      // data) and the MAC itself is not a secret — both are needed to reproduce
      // the serialization offline. Temporary: remove once a real payment verifies.
      signedFields: Object.fromEntries(keys.map((k) => [k, data[k]])),
      received: received.trim(),
      candidates,
      hasSignatureHeader: request.headers.has('x-kashier-signature'),
      otherSigHeaders: [...request.headers.keys()].filter((h) => /sign|hash|hmac/i.test(h)),
    });
    return NextResponse.json({ success: false, error: 'Invalid signature' }, { status: 401 });
  }

  // 2) Only ingest settled (SUCCESS) payments; ack everything else without writing.
  const status = String(data.status || '').toUpperCase();
  if (status !== 'SUCCESS') {
    return NextResponse.json({ success: true, ignored: true, reason: `status=${status || 'unknown'}` });
  }

  const transactionId = String(data.transactionId || data.kashierOrderId || '').trim();
  if (!transactionId) {
    return NextResponse.json({ success: false, error: 'Missing transactionId' }, { status: 400 });
  }

  const amount = Number(data.amount);
  const currency = String(data.currency || 'EGP').toUpperCase();
  const method = String(data.method || '').toLowerCase(); // card / wallet / ...
  const orderRef = data.orderReference || data.merchantOrderId || null;
  const payerPhone = extractPayerPhone(data);
  const senderName = extractCustomerName(data);

  let txDate = data.creationDate ? new Date(data.creationDate) : new Date();
  if (isNaN(txDate.getTime())) txDate = new Date();

  const db = getAdminDb();

  // 3) Idempotency: deterministic doc id keyed by the Kashier transaction id so
  //    webhook retries (or duplicate deliveries) overwrite the same doc, never add.
  const safeId = `kashier_${transactionId.replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 1400);
  const docRef = db.collection('sms_payments').doc(safeId);

  try {
    const existing = await docRef.get();
    if (existing.exists) {
      return NextResponse.json({ success: true, id: safeId, duplicate: true });
    }
  } catch (e) {
    console.warn('[kashier-webhook] dedupe check failed, continuing', e);
  }

  const methodLabel = method === 'wallet' ? 'محفظة إلكترونية' : method === 'card' ? 'بطاقة' : (method || 'أونلاين');
  const message =
    `دفعة Kashier ${isNaN(amount) ? '' : amount} ${currency} عبر ${methodLabel} — حالة: ناجحة` +
    `${senderName ? ` — العميل: ${senderName}` : ''}` +
    `${orderRef ? ` — مرجع الطلب: ${orderRef}` : ''}` +
    ` — رقم العملية: ${transactionId}`;

  const receivedAt = Timestamp.now();
  const record = {
    sender: 'Kashier',
    message,
    extractedAmount: isNaN(amount) ? null : amount,
    currency,
    timestamp: Timestamp.fromDate(txDate),
    receivedAt,
    sim: null,
    receiverNumber: 'Kashier',
    senderName: senderName || null,
    reference: transactionId, // stable idempotency + ledger key (no collision with numeric SMS refs)
    payerPhone: payerPhone || null,
    provider: 'kashier' as const,
    isMatched: false,
    matchStatus: 'unmatched' as const,
    matchedTaskId: null,
    matchedAt: null,
    matchedClientName: null,
    matchedFromScreenshot: null,
    matchConfidence: null,
    matchReasons: null,
    claimedTaskId: null,
    claimedClientName: null,
    notes: null,
    // Kashier-specific traceability (extra fields, ignored by the page UI)
    kashierTransactionId: transactionId,
    kashierOrderId: data.kashierOrderId || null,
    merchantOrderId: data.merchantOrderId || null,
    kashierMethod: method || null,
    kashierResponseMessage: data.transactionResponseMessage || null,
    // false = accepted on source IP only (see the interim note above): review by hand.
    signatureVerified,
    ...(signatureVerified ? {} : { notes: 'توقيع Kashier غير متحقق — اتقبلت لأنها جاية من عنوان Kashier. راجعها في بورتال Kashier قبل الاعتماد.' }),
  };

  try {
    // A concurrent delivery can finish and be matched after the dedupe read.
    await docRef.create(record);
  } catch (e) {
    if ((e as { code?: number })?.code === 6) {
      return NextResponse.json({ success: true, id: safeId, duplicate: true });
    }
    console.error('[kashier-webhook] failed to write payment', e);
    return NextResponse.json({ success: false, error: 'Write failed' }, { status: 500 });
  }

  if (signatureVerified && Number.isFinite(amount) && amount > 0) await shadowReceipt(db, { source: 'kashier', sourceId: transactionId, amount, provider: 'kashier', reference: transactionId, currency, actor: 'system:kashier', payload: record });

  // 4) Run the same auto-matcher used for SMS (gated by the same kill-switch).
  //    Kashier = settled money, but we still only auto-confirm on a hard identity
  //    signal (payer phone) inside the matcher — otherwise it routes to 1-click review.
  let matchDecision: string | undefined;
  if (process.env.AUTO_MATCH_ENABLED === 'true' && record.extractedAmount && signatureVerified) {
    try {
      const res = await runAutoMatch(db, safeId, {
        extractedAmount: record.extractedAmount,
        payerPhone: record.payerPhone,
        senderName: record.senderName,
        reference: record.reference,
        receivedAt,
      });
      matchDecision = res.decision;
    } catch (e) {
      console.error('[kashier-webhook] auto-match failed:', e);
    }
  }

  console.log(
    `[kashier-webhook] saved ${safeId}: ${record.extractedAmount} ${currency} ` +
      `(${method || 'online'}), match: ${matchDecision || 'off'}`,
  );

  return NextResponse.json({ success: true, id: safeId, match: matchDecision });
}

/** Lightweight health check so the owner can confirm the URL is live (no secrets). */
export async function GET() {
  return NextResponse.json({
    ok: true,
    service: 'kashier-webhook',
    configured: !!process.env.KASHIER_PAYMENT_API_KEY,
  });
}
