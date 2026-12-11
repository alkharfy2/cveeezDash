import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { SANAD_PUBLIC_ORIGIN } from './config';
import { sanadLog } from '../redact';

export const REVIEWER_CONFIG = 'sanad_config/gmail_reviewer';
export const REVIEWER_SESSIONS = 'sanad_oauth_reviewer_sessions';
export const REVIEWER_DAYS = 'sanad_oauth_reviewer_days';
export const REVIEWER_COOKIE = '__Host-sanad_reviewer';
export const REVIEWER_PATH = '/google-review';
export const REVIEWER_DEMO_PATH = '/google-review/demo';
export const REVIEWER_TTL_MS = 86_400_000;
export const REVIEWER_CAP = 3;
export const reviewerHash = (s: string) => createHash('sha256').update(s).digest('hex');
export const validReviewerId = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_-]{43}$/.test(s);
export const reviewerOwnerId = (sessionId: string): string | null => validReviewerId(sessionId) ? `reviewer_${sessionId}` : null;
export interface ReviewerConfig { key: string; enabled: boolean; createdAtMs: number; createdBy: string }
export interface ReviewerSession { keyHash: string; createdAtMs: number; expiresAtMs: number }

/** Hash both inputs to fixed length before constant-time comparison. Never log either input. */
export function reviewerKeyMatches(config: ReviewerConfig | undefined, key: unknown): boolean {
  const candidate = typeof key === 'string' ? key : '';
  const equal = timingSafeEqual(Buffer.from(reviewerHash(config?.key ?? ''), 'hex'), Buffer.from(reviewerHash(candidate), 'hex'));
  return equal && config?.enabled === true && validReviewerId(config.key) && validReviewerId(candidate);
}
export async function reviewerAdminView(db: Firestore) {
  const c = (await db.doc(REVIEWER_CONFIG).get()).data() as ReviewerConfig | undefined;
  return { enabled: c?.enabled === true, url: c?.enabled && validReviewerId(c.key)
    ? `${SANAD_PUBLIC_ORIGIN}${REVIEWER_PATH}?k=${c.key}` : null };
}
export async function updateReviewerKey(db: Firestore, uid: string, action: 'rotate' | 'disable', nowMs: number) {
  if (action === 'rotate') await db.doc(REVIEWER_CONFIG).set({ key: randomBytes(32).toString('base64url'), enabled: true, createdAtMs: nowMs, createdBy: uid } satisfies ReviewerConfig);
  else await db.runTransaction(async tx => {
    const ref = db.doc(REVIEWER_CONFIG);
    if ((await tx.get(ref)).exists) tx.update(ref, { enabled: false });
  });
  sanadLog.info('gmail:reviewer', action === 'rotate' ? 'key_rotated' : 'key_disabled');
  return reviewerAdminView(db);
}
export async function createReviewerSession(db: Firestore, key: unknown, nowMs: number): Promise<string | null> {
  const id = randomBytes(32).toString('base64url');
  return db.runTransaction(async tx => {
    const c = (await tx.get(db.doc(REVIEWER_CONFIG))).data() as ReviewerConfig | undefined;
    if (!reviewerKeyMatches(c, key)) return null;
    tx.create(db.doc(`${REVIEWER_SESSIONS}/${id}`), { keyHash: reviewerHash(c!.key), createdAtMs: nowMs, expiresAtMs: nowMs + REVIEWER_TTL_MS } satisfies ReviewerSession);
    return id;
  });
}
export async function readReviewerSession(db: Firestore, id: string | undefined, nowMs: number, tx?: Transaction): Promise<ReviewerSession | null> {
  if (!validReviewerId(id)) return null;
  const read = (path: string) => tx ? tx.get(db.doc(path)) : db.doc(path).get();
  const [session, settings] = await Promise.all([read(`${REVIEWER_SESSIONS}/${id}`), read(REVIEWER_CONFIG)]);
  const s = session.data() as ReviewerSession | undefined, c = settings.data() as ReviewerConfig | undefined;
  return s && s.expiresAtMs > nowMs && c?.enabled === true && s.keyHash === reviewerHash(c.key ?? '') ? s : null;
}
export const reviewerHasCapacity = (connectedOwners: readonly string[], ownerId: string) =>
  connectedOwners.includes(ownerId) || connectedOwners.length < REVIEWER_CAP;
export function gmailCallbackPath(kind: string | null, result: string): string {
  return `${kind === 'reviewer' ? REVIEWER_DEMO_PATH : '/connect/done'}?r=${encodeURIComponent(result)}`;
}
