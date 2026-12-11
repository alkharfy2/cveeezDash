/**
 * Phase C exit (L5): a staff member connects their own Gmail on a phone and sends ONE test email to a staff test
 * inbox (`SANAD_GMAIL_TEST_INBOXES`) through the real Gmail sender. Admin only; at most 5 a day per staff member;
 * never a customer and never an employer address. Independent of the customer dry-run switch (DECISIONS #61).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { businessYmd } from '@/lib/tz';
import type { SanadMailMessage } from '../daily/sender';
import { readSanadRuntimeFresh } from '../config';
import type { GmailConfig } from './config';
import { issueConnectLink, OAUTH, readGmailToken, revokeGmail, staffOwnerId, type GmailTokenStatus } from './oauth';
import { gmailMailSender, testInboxes } from './sender';

type Env = Record<string, string | undefined>;
export const SMOKE_DAILY_LIMIT = 5;
const SMOKE_COUNTERS = 'sanad_oauth_smoke_days';

/** A one-page PDF ("Sanad by CVeeez — Gmail test"), built by hand so the smoke test needs no renderer. */
export function smokePdf(text = 'Sanad by CVeeez - Gmail connection test'): Buffer {
  const lines = text.split('\n').map(line => line.replace(/[\\()]/g, '\\$&'));
  const stream = `BT /F1 18 Tf 72 720 Td ${lines.map((line, i) => `${i ? '0 -28 Td ' : ''}(${line}) Tj`).join(' ')} ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => { const at = Buffer.byteLength(out); out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

export interface GmailAdminView {
  configured: boolean; testInboxes: number;
  me: { status: GmailTokenStatus; email: string | null; connectedAtMs: number } | null;
  counts: Record<GmailTokenStatus, number> & { retired: number };
  smokeToday: number;
}
export async function gmailAdminView(db: Firestore, uid: string, opts: { config: GmailConfig | null; env?: Env; nowMs: number }): Promise<GmailAdminView> {
  const owner = staffOwnerId(uid), statuses: GmailTokenStatus[] = ['connected', 'disconnected', 'revoke_pending', 'revoked'];
  const [me, retired, smoke, reviewers, ...counts] = await Promise.all([
    owner ? readGmailToken(db, owner) : null, db.collection(OAUTH.retired).count().get(),
    db.doc(`${SMOKE_COUNTERS}/${uid}_${businessYmd(opts.nowMs)}`).get(),
    db.collection(OAUTH.tokens).where('kind', '==', 'reviewer').select('status').get(),
    ...statuses.map(s => db.collection(OAUTH.tokens).where('status', '==', s).count().get()),
  ]);
  return {
    configured: !!opts.config, testInboxes: testInboxes(opts.env).length,
    me: me ? { status: me.status, email: me.email, connectedAtMs: me.connectedAtMs } : null,
    counts: { ...Object.fromEntries(statuses.map((s, i) => [s, counts[i].data().count - reviewers.docs.filter(d => d.data().status === s).length])) as Record<GmailTokenStatus, number>, retired: retired.data().count },
    smokeToday: Number(smoke.data()?.count ?? 0),
  };
}

export async function staffConnectLink(db: Firestore, uid: string, opts: { config: GmailConfig; env?: Env; nowMs: number }) {
  const owner = staffOwnerId(uid);
  return owner ? issueConnectLink(db, owner, { config: opts.config, env: opts.env, nowMs: opts.nowMs }) : null;
}

export async function staffRevoke(db: Firestore, uid: string, opts: { config: GmailConfig; nowMs: number }) {
  const owner = staffOwnerId(uid);
  return owner ? revokeGmail(db, owner, { config: opts.config, nowMs: opts.nowMs, reason: 'staff' }) : 'none';
}

export type SmokeResult = { status: 'sent'; providerRef: string } | { status: 'refused'; code: string }
  | { status: 'failed' | 'ambiguous'; code: string };
export async function staffSmokeSend(db: Firestore, uid: string, opts: { config: GmailConfig; env?: Env; nowMs: number }): Promise<SmokeResult> {
  const owner = staffOwnerId(uid), env = opts.env ?? process.env;
  if (!owner) return { status: 'refused', code: 'invalid_staff' };
  if (!testInboxes(env).length) return { status: 'refused', code: 'no_test_inbox' };
  const sender = gmailMailSender({ db, config: opts.config, env, now: () => opts.nowMs });
  const ready = await sender.preflight!(owner, 'test');
  if (!ready.ok) return { status: 'refused', code: ready.code };
  const counter = db.doc(`${SMOKE_COUNTERS}/${uid}_${businessYmd(opts.nowMs)}`);
  const allowed = await db.runTransaction(async tx => {
    const count = Number((await tx.get(counter)).data()?.count ?? 0);
    if (count >= SMOKE_DAILY_LIMIT) return false;
    tx.set(counter, { count: count + 1, uid, atMs: opts.nowMs });
    return true;
  });
  if (!allowed) return { status: 'refused', code: 'daily_limit' };
  const pdf = smokePdf();
  const message: SanadMailMessage = {
    applicationId: `smoke_${uid}_${opts.nowMs}_${randomBytes(4).toString('hex')}`, to: testInboxes(env)[0], scope: 'test',
    subject: 'Sanad by CVeeez — Gmail test · تجربة سند',
    body: 'This is a staff test email from Sanad by CVeeez, sent through the Gmail API from the connected staff account.\n\nده إيميل تجربة من سند، اتبعت من حساب Gmail المربوط.',
    attachment: { fileId: 'smoke', fileName: 'Sanad-test.pdf', sha256: createHash('sha256').update(pdf).digest('hex'), bytes: pdf },
  };
  const outcome = await sender.send(owner, message, async () => {
    const [runtime, token] = await Promise.all([readSanadRuntimeFresh(env, db), readGmailToken(db, owner)]);
    // Staff smoke deliberately ignores customer dry mode, but never a kill or a replaced/disconnected grant.
    return runtime.enabled && !runtime.killed && token?.status === 'connected'
      && token.generation === ready.grant?.generation && token.subHash === ready.grant?.subHash;
  });
  return outcome.result === 'sent' ? { status: 'sent', providerRef: outcome.providerRef }
    : { status: outcome.result === 'ambiguous' ? 'ambiguous' : 'failed', code: outcome.code };
}
