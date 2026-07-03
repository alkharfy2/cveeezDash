// Isolated auth for the Moderator Academy — SERVER ONLY.
// Candidates have NO Firebase Auth identity (Approach B), so /dashboard and every
// operator API route are unreachable to them by construction. Auth here is a
// self-contained password + HMAC-signed-token + httpOnly-cookie scheme.
// Requires env: ACADEMY_TOKEN_SECRET.
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'crypto';

export const ACADEMY_COOKIE = 'academy_session';
export const SESSION_TTL_MS = 1000 * 60 * 60 * 8;        // 8 hours
export const INVITE_TTL_MS = 1000 * 60 * 60 * 24 * 7;    // 7 days

function secret(): string {
  const s = process.env.ACADEMY_TOKEN_SECRET || '';
  if (!s || s.length < 16) throw new Error('ACADEMY_TOKEN_SECRET is not set (need >=16 chars)');
  return s;
}

/** True when ACADEMY_TOKEN_SECRET is present + long enough. Lets routes fail cleanly (not 500). */
export function academyConfigured(): boolean {
  return (process.env.ACADEMY_TOKEN_SECRET || '').length >= 16;
}

// ---- Passwords (scrypt) ----
export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(pw, salt, 32);
  return salt.toString('hex') + ':' + hash.toString('hex');
}

export function verifyPassword(pw: string, stored: string): boolean {
  const [saltHex, hashHex] = (stored || '').split(':');
  if (!saltHex || !hashHex) return false;
  try {
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    const actual = scryptSync(pw, salt, expected.length);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

// ---- Signed tokens (HMAC-SHA256) — used for invite links and session cookies ----
export type TokenKind = 'session' | 'invite';
export interface TokenPayload { uid: string; kind: TokenKind; exp: number; }

function sign(body: string): string {
  return createHmac('sha256', secret()).update(body).digest('base64url');
}

export function createToken(uid: string, kind: TokenKind, ttlMs: number): string {
  const payload: TokenPayload = { uid, kind, exp: Date.now() + ttlMs };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return body + '.' + sign(body);
}

export function verifyToken(token: string, kind: TokenKind): TokenPayload | null {
  if (!token) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  let expected: string;
  try { expected = sign(body); } catch { return null; }
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString()) as TokenPayload;
    if (payload.kind !== kind) return null;
    if (typeof payload.exp !== 'number' || payload.exp < Date.now()) return null;
    if (!payload.uid || typeof payload.uid !== 'string') return null;
    return payload;
  } catch {
    return null;
  }
}

// ---- Credential generation ----
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'; // no ambiguous chars

function randomCode(len: number): string {
  const bytes = randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

export function generatePassword(): string {
  return randomCode(10);
}

/** e.g. "mod-7Kf3Qp" — friendly-ish, collision-checked by the caller. */
export function generateUsername(): string {
  return 'mod-' + randomCode(6);
}
