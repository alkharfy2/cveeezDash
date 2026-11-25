/**
 * Key-encryption key for Sanad's OAuth tokens (DECISIONS #47): Cloud KMS over REST.
 * Each token's own data key is wrapped here; the KMS key never leaves Google, and every
 * unwrap is audit-logged there. No retries: a failed call fails the caller, which retries later.
 */
import { sanadLog } from '../redact';
import { parseServiceAccount, serviceAccountTokenSource, type TokenSourceDeps } from './google-sa';

export interface SanadKek {
  /** Stored next to each ciphertext; a different id never decrypts it. */
  readonly id: string;
  wrap(dek: Buffer, aad: Buffer): Promise<Buffer>;
  unwrap(wrapped: Buffer, aad: Buffer): Promise<Buffer>;
}
export class SanadKmsError extends Error {
  constructor(readonly code: 'kms_unavailable' | 'kms_rejected', status: number) {
    super(`${code} (${status})`); this.name = 'SanadKmsError';
  }
}

export const KMS_SCOPE = 'https://www.googleapis.com/auth/cloudkms';
export const KMS_BASE_URL = 'https://cloudkms.googleapis.com';
const KEY_NAME = /^projects\/[a-z][a-z0-9-]{4,28}[a-z0-9]\/locations\/[a-z0-9-]{1,40}\/keyRings\/[A-Za-z0-9_-]{1,63}\/cryptoKeys\/[A-Za-z0-9_-]{1,63}$/;
export const validKmsKeyName = (name: string) => KEY_NAME.test(name);

export interface KmsKekOptions {
  keyName: string; accessToken: () => Promise<string>;
  baseUrl?: string; fetchImpl?: typeof fetch; timeoutMs?: number;
}

export function gcpKmsKek(opts: KmsKekOptions): SanadKek {
  if (!validKmsKeyName(opts.keyName)) throw new Error('Invalid Cloud KMS key name');
  const fetchImpl = opts.fetchImpl ?? fetch, base = (opts.baseUrl ?? KMS_BASE_URL).replace(/\/+$/, '');
  async function call(op: 'encrypt' | 'decrypt', body: Record<string, string>): Promise<Record<string, unknown>> {
    // The bearer first, so the KMS call gets its whole timeout.
    let bearer: string;
    try { bearer = await opts.accessToken(); }
    catch (error) { sanadLog.warn('gmail:kms', 'service account token unavailable', error); throw new SanadKmsError('kms_unavailable', 0); }
    let res: Response;
    try {
      res = await fetchImpl(`${base}/v1/${opts.keyName}:${op}`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
        headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch { throw new SanadKmsError('kms_unavailable', 0); }
    const json = await res.json().catch(() => null) as Record<string, unknown> | null;
    if (!res.ok || !json) {
      // Only a decrypt INVALID_ARGUMENT means "this ciphertext + AAD will never open". A disabled key version
      // (FAILED_PRECONDITION, also 400), auth errors and outages are not tampering.
      const status = (json?.error as { status?: unknown } | undefined)?.status;
      throw new SanadKmsError(op === 'decrypt' && res.status === 400 && status === 'INVALID_ARGUMENT' ? 'kms_rejected' : 'kms_unavailable', res.status);
    }
    return json;
  }
  const field = (json: Record<string, unknown>, name: string): Buffer => {
    const value = json[name];
    const bytes = typeof value === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(value) ? Buffer.from(value, 'base64') : null;
    if (!bytes || !bytes.length || bytes.toString('base64') !== value) throw new SanadKmsError('kms_unavailable', 200);
    return bytes;
  };
  return {
    id: opts.keyName,
    async wrap(dek, aad) {
      return field(await call('encrypt', { plaintext: dek.toString('base64'), additionalAuthenticatedData: aad.toString('base64') }), 'ciphertext');
    },
    async unwrap(wrapped, aad) {
      return field(await call('decrypt', { ciphertext: wrapped.toString('base64'), additionalAuthenticatedData: aad.toString('base64') }), 'plaintext');
    },
  };
}

type Env = Record<string, string | undefined>;
/** `SANAD_KMS_KEY_NAME` + `SANAD_KMS_SA_JSON` (the KMS-only service account). Null when either is missing or invalid. */
export function kekFromEnv(env: Env = process.env, deps: TokenSourceDeps & { baseUrl?: string } = {}): SanadKek | null {
  const keyName = env.SANAD_KMS_KEY_NAME?.trim() ?? '', sa = parseServiceAccount(env.SANAD_KMS_SA_JSON);
  if (!validKmsKeyName(keyName) || !sa) return null;
  return gcpKmsKek({ keyName, accessToken: serviceAccountTokenSource(sa, KMS_SCOPE, deps),
    baseUrl: deps.baseUrl, fetchImpl: deps.fetchImpl, timeoutMs: deps.timeoutMs });
}
