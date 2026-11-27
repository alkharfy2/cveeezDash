import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { parseMailbox } from '../jobs/verify';

export interface SanadMailMessage {
  applicationId: string; to: string; subject: string; body: string;
  /** 'test' = staff allocation: the Gmail sender delivers it to a staff test inbox, never to `to` (L6). */
  scope: 'live' | 'test';
  attachment: { fileId: string; fileName: string; sha256: string; bytes?: Uint8Array };
}
export type SanadSendOutcome = { result: 'sent'; providerRef: string }
  | { result: 'aborted'; code: string }
  | { result: 'retryable_rejection'; code: string; retryAtMs: number }
  | { result: 'failed_definite'; code: string } | { result: 'ambiguous'; code: string };
export type GmailGrant = { generation: number; subHash: string };
export type SanadPreflight = { ok: true; grant?: GmailGrant } | { ok: false; code: string };
export interface SanadMailSender {
  readonly kind: 'dry' | 'gmail';
  /** Called BEFORE `authoriseSend`: a missing or broken Gmail connection never spends a ledger slot. Never sends. */
  preflight?(convId: string, scope: 'live' | 'test'): Promise<SanadPreflight>;
  send(convId: string, m: SanadMailMessage, authorise: () => Promise<boolean>): Promise<SanadSendOutcome>;
}
export const DRY_SENDS = 'sanad_dry_sends';
export const mailHash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
export async function finalMailAuthorisation(authorise: () => Promise<boolean>): Promise<boolean> {
  try { return await authorise(); } catch { return false; }
}

/** No transport, address, text, CV bytes or file id is persisted here. */
export function dryMailSender(db: Firestore, now: () => number = Date.now): SanadMailSender {
  return { kind: 'dry', async send(convId, m, authorise) {
    if (!await finalMailAuthorisation(authorise)) return { result: 'aborted', code: 'authorisation_refused' };
    const mailbox = parseMailbox(m.to);
    if (!mailbox || !/^[A-Za-z0-9_-]{1,240}$/.test(m.applicationId)) {
      return { result: 'failed_definite', code: 'invalid_message' };
    }
    const ref = db.collection(DRY_SENDS).doc(m.applicationId);
    await db.runTransaction(async tx => {
      if ((await tx.get(ref)).exists) return;
      tx.create(ref, { applicationId: m.applicationId, convId, toDomain: mailbox.split('@')[1],
        subjectHash: mailHash(m.subject), bodyHash: mailHash(m.body), attachmentSha256: m.attachment.sha256, atMs: now() });
    });
    return { result: 'sent', providerRef: `dry:${m.applicationId}` };
  } };
}

/**
 * The real transport only when the runtime allows real sends (production + SANAD_DRY_RUN=false +
 * `sanad_config/runtime {dryRun:false}`, see config.ts) AND a Gmail sender exists (client + KMS configured).
 * Every other combination records a dry send.
 */
export function selectMailSender(db: Firestore, sender: SanadMailSender | null, dryRun: boolean,
  now: () => number = Date.now): SanadMailSender {
  return dryRun || !sender ? dryMailSender(db, now) : sender;
}
