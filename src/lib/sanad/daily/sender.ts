import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { parseMailbox } from '../jobs/verify';

export interface SanadMailMessage {
  applicationId: string; to: string; subject: string; body: string;
  attachment: { fileId: string; fileName: string; sha256: string };
}
export type SanadSendOutcome = { result: 'sent'; providerRef: string }
  | { result: 'failed_definite'; code: string } | { result: 'ambiguous'; code: string };
export interface SanadMailSender {
  readonly kind: 'dry' | 'gmail';
  send(convId: string, m: SanadMailMessage): Promise<SanadSendOutcome>;
}
export const DRY_SENDS = 'sanad_dry_sends';
export const mailHash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

/** No transport, address, text, CV bytes or file id is persisted here. */
export function dryMailSender(db: Firestore, now: () => number = Date.now): SanadMailSender {
  return { kind: 'dry', async send(convId, m) {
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

/** Phase C replaces this production force-dry line when the Gmail sender is ready. */
export function selectMailSender(db: Firestore, sender: SanadMailSender, env: Record<string, string | undefined>,
  dryRun: boolean, now: () => number = Date.now): SanadMailSender {
  return process.env.NODE_ENV === 'production' || env.NODE_ENV === 'production' || dryRun
    ? dryMailSender(db, now) : sender;
}
