import { createHash, randomBytes } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { businessYmd } from '@/lib/tz';
import { readSanadRuntimeFresh } from '../config';
import { OAUTH, readGmailToken, revokeGmail, type GmailToken } from './oauth';
import type { GmailConfig } from './config';
import { gmailMailSender } from './sender';
import { smokePdf, type SmokeResult } from './smoke';
import { readReviewerSession, reviewerHasCapacity, reviewerOwnerId, REVIEWER_DAYS, REVIEWER_SESSIONS, REVIEWER_TTL_MS } from './reviewer-access';

type Env = Record<string, string | undefined>;
export const REVIEWER_SESSION_LIMIT = 5, REVIEWER_GLOBAL_LIMIT = 20;
export async function reviewerCapacity(db: Firestore, owner: string): Promise<boolean> {
  const rows = await db.collection(OAUTH.tokens).where('kind', '==', 'reviewer').get();
  return reviewerHasCapacity(rows.docs.filter(d => d.data().status === 'connected').map(d => d.id), owner);
}
/** Reserve before HTTP; failed/ambiguous attempts also consume the allowance, so retries cannot bypass it. */
export async function reserveReviewerSend(db: Firestore, id: string, nowMs: number): Promise<boolean> {
  if (!reviewerOwnerId(id)) return false;
  const day = businessYmd(nowMs), own = db.doc(`${REVIEWER_DAYS}/${id}_${day}`), all = db.doc(`${REVIEWER_DAYS}/global_${day}`);
  return db.runTransaction(async tx => {
    const [a, b] = await Promise.all([tx.get(own), tx.get(all)]);
    const sessionCount = Number(a.data()?.count ?? 0), total = Number(b.data()?.count ?? 0);
    if (sessionCount >= REVIEWER_SESSION_LIMIT || total >= REVIEWER_GLOBAL_LIMIT) return false;
    tx.set(own, { count: sessionCount + 1, atMs: nowMs }); tx.set(all, { count: total + 1, atMs: nowMs });
    return true;
  });
}
export async function reviewerSend(db: Firestore, id: string, opts: { config: GmailConfig; env?: Env; nowMs: number }): Promise<SmokeResult> {
  const env = opts.env ?? process.env, owner = reviewerOwnerId(id);
  if (!owner || !await readReviewerSession(db, id, opts.nowMs)) return { status: 'refused', code: 'invalid_session' };
  const runtime = await readSanadRuntimeFresh(env, db);
  if (!runtime.enabled || runtime.killed) return { status: 'refused', code: 'sanad_off' };
  const sender = gmailMailSender({ db, config: opts.config, env, now: () => opts.nowMs });
  const ready = await sender.preflight!(owner, 'test');
  if (!ready.ok) return { status: 'refused', code: ready.code };
  if (!await reserveReviewerSend(db, id, opts.nowMs)) return { status: 'refused', code: 'daily_limit' };
  const pdf = smokePdf('SYNTHETIC SAMPLE CV\nDemo Candidate\nTarget role: Sample job\nSkills: Communication and organisation\nExperience: Fictional sample project\nEducation: Synthetic example only\nNo real personal data');
  const outcome = await sender.send(owner, {
    applicationId: `reviewer_${id}_${randomBytes(12).toString('hex')}`, to: '', scope: 'test',
    subject: 'Sample job application — Sanad by CVeeez (Google review demo)',
    body: 'Dear Hiring Team,\n\nPlease consider this synthetic sample application for a sample role. The attached sample CV demonstrates how Sanad sends an approved application from a connected Gmail account.\n\nThis is a Google review demo, sent only to the connected account. No real candidate data is included.\n\nKind regards,\nDemo Candidate',
    attachment: { fileId: 'reviewer-sample', fileName: 'Sanad-sample-CV.pdf', sha256: createHash('sha256').update(pdf).digest('hex'), bytes: pdf },
  }, async () => {
    const [r, token, session] = await Promise.all([readSanadRuntimeFresh(env, db), readGmailToken(db, owner), readReviewerSession(db, id, opts.nowMs)]);
    return !!session && r.enabled && !r.killed && token?.status === 'connected'
      && token.generation === ready.grant?.generation && token.subHash === ready.grant?.subHash;
  });
  return outcome.result === 'sent' ? { status: 'sent', providerRef: outcome.providerRef }
    : { status: outcome.result === 'ambiguous' ? 'ambiguous' : 'failed', code: outcome.code };
}
export async function cleanupReviewerGrants(db: Firestore, opts: { config: GmailConfig; nowMs: number }): Promise<number> {
  let done = 0;
  const rows = await db.collection(OAUTH.tokens).where('kind', '==', 'reviewer').get();
  for (const row of rows.docs) {
    const t = row.data() as GmailToken;
    if (t.connectedAtMs <= opts.nowMs - REVIEWER_TTL_MS && t.status !== 'revoked') {
      if (await revokeGmail(db, row.id, { ...opts, reason: 'reviewer_expired' }) === 'revoked') done++;
    }
  }
  for (const [collection, field] of [[REVIEWER_SESSIONS, 'expiresAtMs'], [REVIEWER_DAYS, 'atMs']] as const) {
    const expired = await db.collection(collection).where(field, '<=', opts.nowMs - (field === 'atMs' ? 2 * REVIEWER_TTL_MS : 0)).limit(200).get();
    if (!expired.empty) { const batch = db.batch(); expired.docs.forEach(d => batch.delete(d.ref)); await batch.commit(); }
  }
  return done;
}
