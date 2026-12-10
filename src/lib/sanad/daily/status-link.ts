import { erasureActive } from '../funnel/erasure';
import { randomBytes } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { resolveSanadRuntime } from '../config';
import type { Conversation } from '../funnel/store';
import { SANAD_FILE_SUBJECTS_COLLECTION, validSubjectKey } from '../storage/files';
import { sanadLog } from '../redact';
import { mintSignedLinkToken, validLinkId, verifySignedLinkToken, type SignedLinkKind } from '../signed-link';
import { readDailyConfig } from './config';
import { digestSkipReason } from './store';

type Env = Record<string, string | undefined>;
export const STATUS_LINK_TTL_SECONDS = 7 * 86_400;
export const STATUS_LINKS = 'sanad_status_links';
export const STATUS_LINK_HEADS = 'sanad_status_link_heads';
const KIND: SignedLinkKind = { domain: 'sanad-status-v1|', maxTtlSeconds: STATUS_LINK_TTL_SECONDS, label: 'status' };
export const validStatusLinkId = validLinkId;

export function mintStatusToken(linkId: string, { ttlSeconds = STATUS_LINK_TTL_SECONDS }: { ttlSeconds?: number },
  env: Env = process.env, nowMs = Date.now()): string {
  return mintSignedLinkToken(KIND, linkId, ttlSeconds, env, nowMs);
}

export function verifyStatusToken(token: string, env: Env = process.env, nowMs = Date.now()): { linkId: string } | null {
  return verifySignedLinkToken(KIND, token, env, nowMs);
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
      if (!conv || erasureActive(conv.state, conv.purge) || digestSkipReason(conv.state) || !validSubjectKey(conv.subjectId)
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
