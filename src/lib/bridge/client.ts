/**
 * Signed server-to-server bridge: dashboard → cveeez.net.
 *
 * The two products live in separate Firebase projects (`cveeezdashfinal` vs
 * `studio-6474248261-7d604`), separate Vercel projects and separate repos, so
 * there is no shared user identity to authenticate with. Instead every call
 * carries an HMAC of the raw body plus a timestamp and a nonce.
 *
 * ⚠️ The signing scheme is duplicated verbatim in the site repo at
 * `src/lib/bridge/verify.ts`. Any change here MUST be mirrored there or every
 * bridge call starts failing with 401. The duplication is deliberate — a shared
 * package between two independently-deployed repos would be worse.
 *
 * Contract: CVEEEZ_WHATSAPP_FUNNEL_PLAN.md §2.
 */

import crypto from 'crypto';
import type { CvDataInput } from '@/lib/funnel/completeness';

const SIGNATURE_VERSION = 'v1';
const DEFAULT_TIMEOUT_MS = 45_000; // Puppeteer render on the far side is slow

export type CvTemplateKind = 'ats' | 'standard' | 'gulf' | 'europass';
export type CvLanguage = 'ar' | 'en' | 'both';

export interface CvGenerateRequest {
  /** Idempotency key — the site returns the SAME doc for a repeated requestId. */
  requestId: string;
  taskId: string;
  /** Digits only, no '+' — matches the WhatsApp conversation id. */
  phone: string;
  clientName: string;
  language: CvLanguage;
  template: CvTemplateKind;
  /**
   * 'preview' → flattened PNG, top third readable, rest blurred.
   * 'full'    → clean PDF + DOCX. Only after payment is confirmed.
   */
  mode: 'preview' | 'full';
  profile: CvDataInput;
  /**
   * Whitelist of fact keys the generator may use. The site drops any content it
   * cannot trace back to one of these — the anti-hallucination contract.
   */
  facts: string[];
}

export interface CvGenerateResponse {
  ok: true;
  docId: string;
  /**
   * Flattened PNG, base64. NEVER a PDF: a blurred layer over PDF text hides
   * nothing — the words underneath stay selectable and the paywall is defeated
   * by Ctrl+A. Returned inline rather than as a URL so an unpaid teaser never
   * gets a public address.
   */
  previewImageBase64?: string;
  /** One-tap link that signs the client into the editor with their data loaded. */
  magicLink: string;
  magicLinkExpiresAt: string;
  /** True when a preview was requested but could not be rendered. */
  renderPending?: boolean;
  renderError?: string;
}

export interface CvUnlockRequest {
  requestId: string;
  docId: string;
  phone: string;
  taskId: string;
  amountEgp: number;
  /** InstaPay/VF-Cash reference or Kashier order id — for the site's audit trail. */
  paymentRef: string;
}

export interface CvUnlockResponse {
  ok: true;
  docId: string;
  unlocked: boolean;
  /** Clean, watermark-free PDF, base64. Absent when the render failed. */
  pdfBase64?: string;
  /**
   * The .docx, base64. The funnel promises "PDF + Word" four times — in the
   * teaser caption, printed onto the unlock band in the image itself, and twice
   * in chat — so this is something the client has been sold, not an extra.
   * Absent on its own if only the Word render failed; the PDF still goes out.
   */
  docxBase64?: string;
  renderPending?: boolean;
  renderError?: string;
}

export class BridgeError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = 'BridgeError';
  }
}

function getConfig(): { baseUrl: string; secret: string } {
  const baseUrl = process.env.CVEEEZ_SITE_URL?.trim().replace(/\/+$/, '');
  const secret = process.env.BRIDGE_SHARED_SECRET?.trim();
  if (!baseUrl) throw new BridgeError('CVEEEZ_SITE_URL is not set', 500, 'NOT_CONFIGURED');
  if (!secret) throw new BridgeError('BRIDGE_SHARED_SECRET is not set', 500, 'NOT_CONFIGURED');
  return { baseUrl, secret };
}

/**
 * Signature input. The timestamp and nonce are INSIDE the signed payload — if
 * they were only headers, an attacker could replay a captured body with a fresh
 * timestamp and the signature would still verify.
 */
export function buildSignaturePayload(
  timestamp: string,
  nonce: string,
  rawBody: string,
  /**
   * The route this signature is for. Binds a signature to ONE endpoint — without
   * it, a captured (headers, body) pair could be replayed against any bridge
   * route whose schema the body happened to satisfy.
   *
   * ⚠️ Must match the path string the far side verifies with, exactly.
   */
  path = '',
): string {
  return `${SIGNATURE_VERSION}.${timestamp}.${nonce}.${path}.${rawBody}`;
}

export function signBody(
  secret: string,
  timestamp: string,
  nonce: string,
  rawBody: string,
  path = '',
): string {
  return `${SIGNATURE_VERSION}=${crypto
    .createHmac('sha256', secret)
    .update(buildSignaturePayload(timestamp, nonce, rawBody, path))
    .digest('hex')}`;
}

async function callBridge<TReq, TRes>(
  path: string,
  body: TReq,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<TRes> {
  const { baseUrl, secret } = getConfig();
  const rawBody = JSON.stringify(body);
  const timestamp = Date.now().toString();
  const nonce = crypto.randomUUID();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-bridge-timestamp': timestamp,
        'x-bridge-nonce': nonce,
        // Signed WITH the path — the far side verifies against the same string.
        'x-bridge-signature': signBody(secret, timestamp, nonce, rawBody, path),
      },
      body: rawBody,
      signal: controller.signal,
    });

    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      throw new BridgeError(`Bridge returned non-JSON (${res.status}): ${text.slice(0, 200)}`, res.status, 'BAD_RESPONSE');
    }

    if (!res.ok) {
      const err = parsed as { error?: { code?: string; message?: string } };
      throw new BridgeError(
        err.error?.message || `Bridge call failed (${res.status})`,
        res.status,
        err.error?.code || 'BRIDGE_FAILED',
      );
    }
    return parsed as TRes;
  } catch (e) {
    if (e instanceof BridgeError) throw e;
    if (e instanceof Error && e.name === 'AbortError') {
      throw new BridgeError(`Bridge call to ${path} timed out after ${timeoutMs}ms`, 504, 'TIMEOUT');
    }
    throw new BridgeError(e instanceof Error ? e.message : String(e), 502, 'NETWORK');
  } finally {
    clearTimeout(timer);
  }
}

/** Build a CV on cveeez.net — blurred preview or, once paid, the clean files. */
export function requestCvGenerate(req: CvGenerateRequest): Promise<CvGenerateResponse> {
  return callBridge<CvGenerateRequest, CvGenerateResponse>('/api/bridge/cv-generate', req);
}

/** Unlock a previously-generated CV after payment is confirmed. */
export function requestCvUnlock(req: CvUnlockRequest): Promise<CvUnlockResponse> {
  return callBridge<CvUnlockRequest, CvUnlockResponse>('/api/bridge/cv-unlock', req, 60_000);
}

/** True when both env vars are present — lets callers degrade instead of throwing. */
export function isBridgeConfigured(): boolean {
  return !!process.env.CVEEEZ_SITE_URL?.trim() && !!process.env.BRIDGE_SHARED_SECRET?.trim();
}
