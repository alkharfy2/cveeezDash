import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { resolveSanadRuntime } from '../config';
import type { Conversation } from '../funnel/store';
import { SANAD_FILE_SUBJECTS_COLLECTION, validSubjectKey } from '../storage/files';
import { sanadLog } from '../redact';
import { readDailyConfig } from './config';
import { digestSkipReason } from './store';

type Env = Record<string, string | undefined>;
export const STATUS_LINK_TTL_SECONDS = 7 * 86_400;
export const STATUS_LINKS = 'sanad_status_links';
export const STATUS_LINK_HEADS = 'sanad_status_link_heads';
const DOMAIN = 'sanad-status-v1|';
const validKid = (kid: string) => /^[A-Za-z0-9_-]{1,64}$/.test(kid);
export const validStatusLinkId = (id: string) => /^[A-Za-z0-9_-]{43}$/.test(id)
  && Buffer.from(id, 'base64url').length === 32 && Buffer.from(id, 'base64url').toString('base64url') === id;

function decodeKey(raw: string | undefined): Buffer | null {
  const encoded = raw?.trim() ?? '';
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  const bytes = Buffer.from(encoded, 'base64');
  return bytes.length >= 32 && bytes.toString('base64').replace(/=+$/, '') === encoded.replace(/=+$/, '') ? bytes : null;
}
function currentKey(env: Env): { kid: string; key: Buffer } | null {
  const kid = env.SANAD_FILE_LINK_KEY_ID?.trim() || 'k1', key = decodeKey(env.SANAD_FILE_LINK_KEY);
  return key && validKid(kid) ? { kid, key } : null;
}

export function mintStatusToken(linkId: string, { ttlSeconds = STATUS_LINK_TTL_SECONDS }: { ttlSeconds?: number },
  env: Env = process.env, nowMs = Date.now()): string {
  const current = currentKey(env);
  if (!current) throw new Error('Sanad status link signing key is misconfigured');
  if (!validStatusLinkId(linkId) || !Number.isFinite(nowMs) || !Number.isSafeInteger(ttlSeconds)
    || ttlSeconds < 1 || ttlSeconds > STATUS_LINK_TTL_SECONDS) throw new Error('Invalid Sanad status link input');
  const payload = Buffer.from(JSON.stringify({ l: linkId, exp: Math.floor(nowMs / 1000) + ttlSeconds })).toString('base64url');
  const signed = `${current.kid}.${payload}`;
  return `${signed}.${createHmac('sha256', current.key).update(DOMAIN + signed).digest('base64url')}`;
}

export function verifyStatusToken(token: string, env: Env = process.env, nowMs = Date.now()): { linkId: string } | null {
  const current = currentKey(env);
  if (!current || !Number.isFinite(nowMs) || typeof token !== 'string' || token.length > 2048) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [kid, payload, signature] = parts;
  if (!validKid(kid) || !/^[A-Za-z0-9_-]+$/.test(payload) || !/^[A-Za-z0-9_-]+$/.test(signature)) return null;
  let key: Buffer | null = kid === current.kid ? current.key : null;
  const previousKid = env.SANAD_FILE_LINK_KEY_PREV_ID?.trim();
  if (!key && previousKid && validKid(previousKid) && kid === previousKid) key = decodeKey(env.SANAD_FILE_LINK_KEY_PREV);
  if (!key) return null;
  const expected = createHmac('sha256', key).update(DOMAIN + `${kid}.${payload}`).digest();
  const received = Buffer.from(signature, 'base64url');
  if (received.length !== expected.length || received.toString('base64url') !== signature || !timingSafeEqual(expected, received)) return null;
  try {
    const decoded = Buffer.from(payload, 'base64url');
    if (decoded.toString('base64url') !== payload || !Buffer.from(decoded.toString('utf8')).equals(decoded)) return null;
    const data: unknown = JSON.parse(decoded.toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const { l, exp } = data as Record<string, unknown>, now = Math.floor(nowMs / 1000);
    if (Object.keys(data).sort().join(',') !== 'exp,l' || typeof l !== 'string' || !validStatusLinkId(l)
      || typeof exp !== 'number' || !Number.isSafeInteger(exp) || exp <= now || exp > now + STATUS_LINK_TTL_SECONDS) return null;
    return { linkId: l };
  } catch { return null; }
}

export interface StatusLink {
  convId: string; subjectId: string; createdAtMs: number; expiresAtMs: number; revokedAtMs: number | null;
}

/** Called only for a customer's explicit inbound request, through the ordinary funnel reply. */
export async function issueStatusLink(db: Firestore, convId: string, { env = process.env, nowMs }: { env?: Env; nowMs: number }): Promise<string | null> {
  try {
    const linkId = randomBytes(32).toString('base64url'), token = mintStatusToken(linkId, {}, env, nowMs);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(convId)) return null;
    const issued = await db.runTransaction(async tx => {
      const config = await readDailyConfig(db, tx);
      const runtime = resolveSanadRuntime(env, (await tx.get(db.doc('sanad_config/runtime'))).data() ?? null);
      if (!runtime.enabled || runtime.killed || !config.enabled || !config.statusPageEnabled) return false;
      const conv = (await tx.get(db.doc(`sanad_conversations/${convId}`))).data() as Conversation | undefined;
      if (!conv || conv.purge || digestSkipReason(conv.state) || !validSubjectKey(conv.subjectId)
        || conv.revokedSubjects.includes(conv.subjectId)) return false;
      const headRef = db.doc(`${STATUS_LINK_HEADS}/${convId}`);
      const [barrier, head] = await tx.getAll(db.doc(`${SANAD_FILE_SUBJECTS_COLLECTION}/${conv.subjectId}`), headRef);
      if (barrier.data()?.revoked === true) return false;
      const previousId = head.data()?.linkId;
      const previous = typeof previousId === 'string' && validStatusLinkId(previousId)
        ? await tx.get(db.doc(`${STATUS_LINKS}/${previousId}`)) : null;
      if (previous?.exists && previous.data()?.convId === convId && previous.data()?.revokedAtMs == null) {
        tx.update(previous.ref, { revokedAtMs: nowMs });
      }
      tx.create(db.doc(`${STATUS_LINKS}/${linkId}`), { convId, subjectId: conv.subjectId, createdAtMs: nowMs,
        expiresAtMs: (Math.floor(nowMs / 1000) + STATUS_LINK_TTL_SECONDS) * 1000, revokedAtMs: null } satisfies StatusLink);
      tx.set(headRef, { linkId });
      return true;
    });
    if (!issued) return null;
    const base = env.NEXT_PUBLIC_APP_URL?.trim() || 'https://dash.cveeez.net';
    return `${base.replace(/\/+$/, '')}/s/${token}`;
  } catch {
    sanadLog.warn('daily:status', 'status_link_unavailable');
    return null;
  }
}
