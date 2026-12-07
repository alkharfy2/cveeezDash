import { createHmac, timingSafeEqual } from 'node:crypto';
import { validFileId } from './files';

type Env = Record<string, string | undefined>;
export type FileAudience = 'staff' | 'customer' | 'transport';
const audiences: readonly unknown[] = ['staff', 'customer', 'transport'];
const validKid = (kid: string) => /^[A-Za-z0-9_-]{1,64}$/.test(kid);

function decodeKey(raw: string | undefined): Buffer | null {
  const encoded = raw?.trim() ?? '';
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length < 32 || bytes.toString('base64').replace(/=+$/, '') !== encoded.replace(/=+$/, '')) return null;
  return bytes;
}

function currentKey(env: Env): { kid: string; key: Buffer } | null {
  const kid = env.SANAD_FILE_LINK_KEY_ID?.trim() || 'k1';
  const key = decodeKey(env.SANAD_FILE_LINK_KEY);
  return key && validKid(kid) ? { kid, key } : null;
}

/** B13: the previous key's acceptance window can be capped with SANAD_FILE_LINK_KEY_PREV_UNTIL_MS
 * (rotation time + longest TTL + margin) — see signed-link.ts. Unset = legacy acceptance. */
function previousKey(env: Env, kid: string, nowMs: number): Buffer | null {
  const previousKid = env.SANAD_FILE_LINK_KEY_PREV_ID?.trim();
  if (!previousKid || !validKid(previousKid) || kid !== previousKid) return null;
  const raw = env.SANAD_FILE_LINK_KEY_PREV_UNTIL_MS?.trim();
  if (raw) { const until = Number(raw); if (!Number.isFinite(until) || nowMs > until) return null; }
  return decodeKey(env.SANAD_FILE_LINK_KEY_PREV);
}

export function mintFileToken(
  fileId: string,
  { audience, ttlSeconds = 300 }: { audience: FileAudience; ttlSeconds?: number },
  env: Env = process.env,
  nowMs: number = Date.now(),
): string {
  const current = currentKey(env);
  if (!current) throw new Error('Sanad file link signing key is misconfigured');
  if (!validFileId(fileId) || !audiences.includes(audience) || !Number.isFinite(nowMs) || Number.isNaN(ttlSeconds)) {
    throw new Error('Invalid Sanad file link input');
  }
  const ttl = Math.max(1, Math.min(900, Math.floor(ttlSeconds)));
  const payload = Buffer.from(JSON.stringify({ f: fileId, exp: Math.floor(nowMs / 1000) + ttl, a: audience })).toString('base64url');
  const signed = `${current.kid}.${payload}`;
  return `${signed}.${createHmac('sha256', current.key).update(signed).digest('base64url')}`;
}

export function verifyFileToken(
  token: string, env: Env = process.env, nowMs: number = Date.now(),
): { fileId: string; audience: FileAudience } | null {
  const current = currentKey(env);
  if (!current || !Number.isFinite(nowMs) || typeof token !== 'string' || token.length > 2048) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [kid, payload, signature] = parts;
  if (!validKid(kid) || !/^[A-Za-z0-9_-]+$/.test(payload) || !/^[A-Za-z0-9_-]+$/.test(signature)) return null;
  let key: Buffer | null = kid === current.kid ? current.key : null;
  if (!key) key = previousKey(env, kid, nowMs);
  if (!key) return null;
  const expected = createHmac('sha256', key).update(`${kid}.${payload}`).digest();
  const received = Buffer.from(signature, 'base64url');
  if (received.length !== expected.length || received.toString('base64url') !== signature
    || !timingSafeEqual(expected, received)) return null;
  try {
    const decoded = Buffer.from(payload, 'base64url');
    if (decoded.toString('base64url') !== payload) return null;
    const data: unknown = JSON.parse(decoded.toString('utf8'));
    if (!data || typeof data !== 'object') return null;
    const { f, exp, a } = data as Record<string, unknown>;
    const now = Math.floor(nowMs / 1000);
    if (typeof f !== 'string' || !validFileId(f) || typeof exp !== 'number' || !Number.isSafeInteger(exp)
      // Both slots share one host clock, so no skew allowance: a link never lives past 15 minutes.
      || exp <= now || exp > now + 900 || !audiences.includes(a)) return null;
    return { fileId: f, audience: a as FileAudience };
  } catch {
    return null;
  }
}

export function fileLinkUrl(token: string): string {
  const base = process.env.NEXT_PUBLIC_APP_URL?.trim() || 'https://dash.cveeez.net';
  return `${base.replace(/\/+$/, '')}/api/sanad/files/${token}`;
}
