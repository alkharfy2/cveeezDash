/**
 * Google service-account access tokens (JWT bearer, RFC 7523) for Sanad's Cloud KMS calls only.
 * No SDK: one signed assertion, one POST, no retries. The token URL is fixed; a key file's own
 * `token_uri` is ignored so a tampered credential cannot send the assertion elsewhere.
 */
import { createPrivateKey, createSign } from 'node:crypto';

export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export interface GoogleServiceAccount { clientEmail: string; privateKey: string; keyId: string | null }
export interface TokenSourceDeps { fetchImpl?: typeof fetch; now?: () => number; tokenUrl?: string; timeoutMs?: number }

const SA_EMAIL = /^[a-z][a-z0-9-]{4,29}@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$/;

/** Accepts the downloaded JSON key, raw or base64. Returns null for anything else. */
export function parseServiceAccount(raw: string | undefined): GoogleServiceAccount | null {
  const text = raw?.trim();
  if (!text) return null;
  try {
    const json = text.startsWith('{') ? text : Buffer.from(text, 'base64').toString('utf8');
    const data = JSON.parse(json) as Record<string, unknown>;
    const clientEmail = data.client_email, privateKey = data.private_key, keyId = data.private_key_id;
    if (data.type !== 'service_account' || typeof clientEmail !== 'string' || !SA_EMAIL.test(clientEmail)
      || typeof privateKey !== 'string') return null;
    if (createPrivateKey(privateKey).asymmetricKeyType !== 'rsa') return null;
    return { clientEmail, privateKey, keyId: typeof keyId === 'string' && /^[0-9a-f]{40}$/.test(keyId) ? keyId : null };
  } catch { return null; }
}

const b64url = (value: string | Buffer) => Buffer.from(value).toString('base64url');

export function signAssertion(sa: GoogleServiceAccount, scope: string, audience: string, nowMs: number): string {
  const iat = Math.floor(nowMs / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...(sa.keyId ? { kid: sa.keyId } : {}) }));
  const claims = b64url(JSON.stringify({ iss: sa.clientEmail, scope, aud: audience, iat, exp: iat + 3600 }));
  const signature = createSign('RSA-SHA256').update(`${header}.${claims}`).sign(sa.privateKey);
  return `${header}.${claims}.${b64url(signature)}`;
}

/** A cached bearer for one scope. Refreshes 5 minutes before expiry; concurrent callers share one request. */
export function serviceAccountTokenSource(sa: GoogleServiceAccount, scope: string, deps: TokenSourceDeps = {}): () => Promise<string> {
  const fetchImpl = deps.fetchImpl ?? fetch, now = deps.now ?? Date.now, tokenUrl = deps.tokenUrl ?? GOOGLE_TOKEN_URL;
  let cached: { token: string; untilMs: number } | null = null, pending: Promise<string> | null = null;
  async function fetchToken(): Promise<string> {
    const res = await fetchImpl(tokenUrl, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs ?? 10_000),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: signAssertion(sa, scope, GOOGLE_TOKEN_URL, now()) }),
    });
    const body = await res.json().catch(() => null) as { access_token?: unknown; expires_in?: unknown } | null;
    if (!res.ok || typeof body?.access_token !== 'string' || !body.access_token) throw new Error(`service_account_token_${res.status}`);
    const ttl = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 3600;
    cached = { token: body.access_token, untilMs: now() + Math.max(0, ttl - 300) * 1000 };
    return body.access_token;
  }
  return async () => {
    if (cached && cached.untilMs > now()) return cached.token;
    pending ??= fetchToken().finally(() => { pending = null; });
    return pending;
  };
}
