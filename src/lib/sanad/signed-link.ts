/**
 * Domain-separated HMAC bearer tokens for Sanad's no-login links (status page, Gmail connect).
 * Signed with the file-link keys (`SANAD_FILE_LINK_KEY[_ID]`, previous key accepted for rotation);
 * the payload is only an opaque 32-byte link id and an expiry, so no PII is ever in a URL.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

type Env = Record<string, string | undefined>;
const validKid = (kid: string) => /^[A-Za-z0-9_-]{1,64}$/.test(kid);
export const validLinkId = (id: string) => /^[A-Za-z0-9_-]{43}$/.test(id)
  && Buffer.from(id, 'base64url').length === 32 && Buffer.from(id, 'base64url').toString('base64url') === id;

export function decodeLinkKey(raw: string | undefined): Buffer | null {
  const encoded = raw?.trim() ?? '';
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  const bytes = Buffer.from(encoded, 'base64');
  return bytes.length >= 32 && bytes.toString('base64').replace(/=+$/, '') === encoded.replace(/=+$/, '') ? bytes : null;
}
export function currentLinkKey(env: Env): { kid: string; key: Buffer } | null {
  const kid = env.SANAD_FILE_LINK_KEY_ID?.trim() || 'k1', key = decodeLinkKey(env.SANAD_FILE_LINK_KEY);
  return key && validKid(kid) ? { kid, key } : null;
}

/** B13: cap how long the PREVIOUS signing key stays accepted after a rotation. Token expiry alone
 * does not bound it — a leaked old key could otherwise mint fresh-looking tokens forever (each
 * still passes the exp <= now + maxTtl check). Rotation runbook: when rotating, set
 * SANAD_FILE_LINK_KEY_PREV_UNTIL_MS = rotation time + the longest link TTL (900s) + a safety
 * margin; after that instant the previous key is rejected everywhere. When the variable is unset
 * the legacy unbounded acceptance remains, so existing rotations do not break — the audit report
 * flags setting it as an owner action. */
export function previousLinkKeyAccepted(env: Env, nowMs: number): boolean {
  const raw = env.SANAD_FILE_LINK_KEY_PREV_UNTIL_MS?.trim();
  if (!raw) return true;
  const until = Number(raw);
  return Number.isFinite(until) && nowMs <= until;
}

function previousLinkKey(env: Env, kid: string, nowMs: number): Buffer | null {
  const previousKid = env.SANAD_FILE_LINK_KEY_PREV_ID?.trim();
  if (!previousKid || !validKid(previousKid) || kid !== previousKid || !previousLinkKeyAccepted(env, nowMs)) return null;
  return decodeLinkKey(env.SANAD_FILE_LINK_KEY_PREV);
}

export interface SignedLinkKind { domain: string; maxTtlSeconds: number; label: string }

export function mintSignedLinkToken(kind: SignedLinkKind, linkId: string, ttlSeconds: number, env: Env, nowMs: number): string {
  const current = currentLinkKey(env);
  if (!current) throw new Error(`Sanad ${kind.label} link signing key is misconfigured`);
  if (!validLinkId(linkId) || !Number.isFinite(nowMs) || !Number.isSafeInteger(ttlSeconds)
    || ttlSeconds < 1 || ttlSeconds > kind.maxTtlSeconds) throw new Error(`Invalid Sanad ${kind.label} link input`);
  const payload = Buffer.from(JSON.stringify({ l: linkId, exp: Math.floor(nowMs / 1000) + ttlSeconds })).toString('base64url');
  const signed = `${current.kid}.${payload}`;
  return `${signed}.${createHmac('sha256', current.key).update(kind.domain + signed).digest('base64url')}`;
}

export function verifySignedLinkToken(kind: SignedLinkKind, token: string, env: Env, nowMs: number): { linkId: string } | null {
  const current = currentLinkKey(env);
  if (!current || !Number.isFinite(nowMs) || typeof token !== 'string' || token.length > 2048) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [kid, payload, signature] = parts;
  if (!validKid(kid) || !/^[A-Za-z0-9_-]+$/.test(payload) || !/^[A-Za-z0-9_-]+$/.test(signature)) return null;
  let key: Buffer | null = kid === current.kid ? current.key : null;
  if (!key) key = previousLinkKey(env, kid, nowMs);
  if (!key) return null;
  const expected = createHmac('sha256', key).update(kind.domain + `${kid}.${payload}`).digest();
  const received = Buffer.from(signature, 'base64url');
  if (received.length !== expected.length || received.toString('base64url') !== signature || !timingSafeEqual(expected, received)) return null;
  try {
    const decoded = Buffer.from(payload, 'base64url');
    if (decoded.toString('base64url') !== payload || !Buffer.from(decoded.toString('utf8')).equals(decoded)) return null;
    const data: unknown = JSON.parse(decoded.toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const { l, exp } = data as Record<string, unknown>, now = Math.floor(nowMs / 1000);
    if (Object.keys(data).sort().join(',') !== 'exp,l' || typeof l !== 'string' || !validLinkId(l)
      || typeof exp !== 'number' || !Number.isSafeInteger(exp) || exp <= now || exp > now + kind.maxTtlSeconds) return null;
    return { linkId: l };
  } catch { return null; }
}

/**
 * Keyed derivation under the same keys, domain-separated from every token kind. `kid` (recorded when the
 * value was first derived) selects the previous key during a rotation; omitted = the current key.
 */
export function deriveFromLinkKey(domain: string, input: string, env: Env, kid?: string, nowMs: number = Date.now()): { kid: string; value: Buffer } | null {
  const current = currentLinkKey(env);
  if (!current) return null;
  let key: Buffer | null = !kid || kid === current.kid ? current.key : null;
  if (!key && kid) key = previousLinkKey(env, kid, nowMs);
  if (!key) return null;
  return { kid: kid ?? current.kid, value: createHmac('sha256', key).update(`${domain}${input}`).digest() };
}
