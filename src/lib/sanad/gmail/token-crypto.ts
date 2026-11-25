/**
 * C1 — envelope encryption for OAuth refresh tokens (DECISIONS #47).
 * A fresh AES-256-GCM data key per secret, wrapped by the KEK (Cloud KMS). The AAD names the
 * purpose and the owning conversation, so a ciphertext copied onto another customer never opens.
 * Errors carry a code only, never key material or plaintext.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { SanadKek } from './kms';

export interface SealedSecret { v: 1; kek: string; wrappedDek: string; iv: string; tag: string; ct: string }
export type TokenPurpose = 'gmail_refresh';
export class SanadTokenCryptoError extends Error {
  constructor(readonly code: 'malformed' | 'kek_mismatch' | 'tamper') { super(code); this.name = 'SanadTokenCryptoError'; }
}

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const OWNER = /^[A-Za-z0-9_-]{1,160}$/;
export function tokenAad(purpose: TokenPurpose, ownerId: string): Buffer {
  if (!OWNER.test(ownerId)) throw new SanadTokenCryptoError('malformed');
  return Buffer.from(`sanad-token-v1|${purpose}|${ownerId}`, 'utf8');
}

export async function sealSecret(kek: SanadKek, plaintext: string, aad: Buffer): Promise<SealedSecret> {
  if (!plaintext || plaintext.length > 4096) throw new SanadTokenCryptoError('malformed');
  const dek = randomBytes(32), iv = randomBytes(12);
  try {
    const cipher = createCipheriv('aes-256-gcm', dek, iv).setAAD(aad);
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const wrapped = await kek.wrap(dek, aad);
    return { v: 1, kek: kek.id, wrappedDek: wrapped.toString('base64'), iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'), ct: ct.toString('base64') };
  } finally { dek.fill(0); }
}

function decoded(value: unknown, min: number, max: number): Buffer {
  if (typeof value !== 'string' || !B64.test(value)) throw new SanadTokenCryptoError('malformed');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length < min || bytes.length > max || bytes.toString('base64') !== value) throw new SanadTokenCryptoError('malformed');
  return bytes;
}

export function isSealedSecret(value: unknown): value is SealedSecret {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const s = value as Record<string, unknown>;
  return Object.keys(s).sort().join(',') === 'ct,iv,kek,tag,v,wrappedDek' && s.v === 1
    && ['kek', 'ct', 'iv', 'tag', 'wrappedDek'].every(k => typeof s[k] === 'string');
}

/** Throws `kek_mismatch` for a different KEK id and `tamper` for any authentication failure. */
export async function openSecret(kek: SanadKek, sealed: unknown, aad: Buffer): Promise<string> {
  if (!isSealedSecret(sealed)) throw new SanadTokenCryptoError('malformed');
  if (sealed.kek !== kek.id) throw new SanadTokenCryptoError('kek_mismatch');
  const iv = decoded(sealed.iv, 12, 12), tag = decoded(sealed.tag, 16, 16);
  const ct = decoded(sealed.ct, 1, 8192), wrapped = decoded(sealed.wrappedDek, 16, 4096);
  const dek = await kek.unwrap(wrapped, aad).catch((error: unknown) => {
    if ((error as { code?: unknown })?.code === 'kms_rejected') throw new SanadTokenCryptoError('tamper');
    throw error;
  });
  try {
    if (dek.length !== 32) throw new SanadTokenCryptoError('tamper');
    const decipher = createDecipheriv('aes-256-gcm', dek, iv).setAAD(aad).setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch (error) {
    if (error instanceof SanadTokenCryptoError) throw error;
    throw new SanadTokenCryptoError('tamper');
  } finally { dek.fill(0); }
}
