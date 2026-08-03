/**
 * Signed bridge: verification side (dashboard ← cveeez.net).
 *
 * The bridge is bidirectional. The dashboard CALLS the site to build a CV
 * (`./client.ts`), and the site CALLS BACK when a payment lands in its Kashier
 * account — money arrives on the site's merchant but the task lives here, so
 * the callback is what keeps `tasks.financialPaid` the single source of truth.
 *
 * ⚠️ Signing scheme is duplicated verbatim in the site repo at
 * `src/lib/bridge/verify.ts` and in `./client.ts` here. Change one, change all
 * three or every bridge call starts failing with 401.
 */

import crypto from 'crypto';
import { getAdminDb } from '@/lib/firebase-admin';
import { buildSignaturePayload } from './client';

const SIGNATURE_VERSION = 'v1';
const MAX_CLOCK_SKEW_MS = 5 * 60_000;
const NONCE_TTL_MS = 10 * 60_000;
const NONCE_COLLECTION = 'bridge_nonces';

export type BridgeFailureCode =
  | 'NOT_CONFIGURED' | 'MISSING_HEADERS' | 'BAD_TIMESTAMP'
  | 'EXPIRED' | 'BAD_SIGNATURE' | 'REPLAYED';

export interface BridgeVerifyResult {
  ok: boolean;
  code?: BridgeFailureCode;
  message?: string;
}

/**
 * Length-tolerant constant-time compare.
 * `crypto.timingSafeEqual` throws when lengths differ, which would 500 the
 * route instead of returning a clean 401.
 */
function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/** Verify with the RAW body text — re-serialising a parsed object breaks the HMAC. */
export async function verifyBridgeRequest(
  headers: Headers,
  rawBody: string,
  /** Route path this signature must be bound to — see buildSignaturePayload. */
  path = '',
): Promise<BridgeVerifyResult> {
  const secret = process.env.BRIDGE_SHARED_SECRET?.trim();
  if (!secret) {
    console.error('[bridge] BRIDGE_SHARED_SECRET is not set — refusing all bridge calls');
    return { ok: false, code: 'NOT_CONFIGURED', message: 'Bridge not configured' };
  }

  const timestamp = headers.get('x-bridge-timestamp');
  const nonce = headers.get('x-bridge-nonce');
  const signature = headers.get('x-bridge-signature');
  if (!timestamp || !nonce || !signature) {
    return { ok: false, code: 'MISSING_HEADERS', message: 'Missing bridge headers' };
  }

  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) {
    return { ok: false, code: 'BAD_TIMESTAMP', message: 'Invalid timestamp' };
  }
  // Absolute value — a far-future timestamp would otherwise stay valid forever.
  if (Math.abs(Date.now() - ts) > MAX_CLOCK_SKEW_MS) {
    return { ok: false, code: 'EXPIRED', message: 'Request timestamp outside allowed window' };
  }

  const expected = `${SIGNATURE_VERSION}=${crypto
    .createHmac('sha256', secret)
    .update(buildSignaturePayload(timestamp, nonce, rawBody, path))
    .digest('hex')}`;

  if (!safeEqual(signature, expected)) {
    console.warn('[bridge] signature mismatch');
    return { ok: false, code: 'BAD_SIGNATURE', message: 'Invalid signature' };
  }

  if (!/^[A-Za-z0-9_-]{8,128}$/.test(nonce)) {
    return { ok: false, code: 'MISSING_HEADERS', message: 'Malformed nonce' };
  }
  // `create()` throws when the doc exists — check-and-claim in one atomic op, so
  // two concurrent replays cannot both win.
  try {
    await getAdminDb().collection(NONCE_COLLECTION).doc(nonce).create({
      usedAt: new Date(),
      expiresAt: new Date(Date.now() + NONCE_TTL_MS),
    });
  } catch {
    return { ok: false, code: 'REPLAYED', message: 'Nonce already used' };
  }

  maybeSweep();
  return { ok: true };
}

export function bridgeFailureStatus(code: BridgeFailureCode): number {
  return code === 'NOT_CONFIGURED' ? 500 : 401;
}

/**
 * Opportunistic nonce sweep — mirrors the site side.
 *
 * Without it `bridge_nonces` grows by one document per bridge call forever.
 * This project has already had one Firestore quota outage caused by unbounded
 * growth, so the collection cleans itself rather than relying on a TTL policy
 * somebody has to remember to configure. Sampled + hard-capped so the sweep
 * costs far less than the garbage it removes.
 */
const SWEEP_PROBABILITY = 0.02;
const SWEEP_BATCH = 200;

async function sweepExpiredNonces(): Promise<void> {
  try {
    const db = getAdminDb();
    const stale = await db
      .collection(NONCE_COLLECTION)
      .where('expiresAt', '<', new Date())
      .limit(SWEEP_BATCH)
      .get();
    if (stale.empty) return;
    const batch = db.batch();
    stale.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  } catch {
    // Best-effort: a failed sweep must never affect the request that triggered it.
  }
}

function maybeSweep(): void {
  if (Math.random() < SWEEP_PROBABILITY) void sweepExpiredNonces();
}
