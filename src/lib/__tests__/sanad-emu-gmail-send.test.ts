import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { mailHash, type SanadMailMessage } from '../sanad/daily/sender';
import { readGmailConfig, type GmailConfig } from '../sanad/gmail/config';
import { OAUTH, readGmailToken, SANAD_GMAIL_SCOPES, type GmailToken } from '../sanad/gmail/oauth';
import { gmailMailSender, MAIL_ATTEMPTS } from '../sanad/gmail/sender';
import { sealSecret, tokenAad } from '../sanad/gmail/token-crypto';
import { dailyFixture, env as dailyEnv } from './sanad-daily-fixtures';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, fakeKek, startFakeGoogle, type FakeGoogle } from './sanad-gmail-fixtures';

// C3 (L3): the Gmail sender behind the real send queue — at most one Gmail call per application, outages never spend
// a slot, ambiguous results go to review, staff test items reach only the staff test inbox.
const gEnv = { ...dailyEnv, SANAD_GOOGLE_CLIENT_ID: FAKE_CLIENT_ID, SANAD_GOOGLE_CLIENT_SECRET: FAKE_CLIENT_SECRET };
const SEND = '/gmail/v1/users/me/messages/send';
const decode = (raw: string) => Buffer.from(raw, 'base64url').toString('utf8');

async function scenario(name: string, run: (x: { db: Firestore; google: FakeGoogle; config: GmailConfig; kek: ReturnType<typeof fakeKek>;
  connect: (convId: string, sub?: string) => Promise<string> }) => Promise<void>) {
  const projectId = `demo-gmail-send-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId);
  const google = await startFakeGoogle(), kek = fakeKek(), db = getFirestore(app);
  const config = readGmailConfig(gEnv, { kek, endpoints: { auth: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: `${google.url}/token`, revoke: `${google.url}/revoke`, gmail: google.url } })!;
  let n = 0;
  const connect = async (convId: string, sub = `${2000 + ++n}`) => {
    const refresh = google.seedGrant({ sub, email: `c${sub}@gmail.com` });
    await db.doc(`${OAUTH.tokens}/${convId}`).set({ ownerId: convId, kind: convId.startsWith('staff_') ? 'staff' : 'customer', subjectId: null,
      status: 'connected', email: `c${sub}@gmail.com`, emailHash: `e${sub}`, subHash: `s${sub}`, scopes: [...SANAD_GMAIL_SCOPES],
      sealed: await sealSecret(kek, refresh, tokenAad('gmail_refresh', convId)), generation: 1, connectedAtMs: 1, updatedAtMs: 1,
      endedAtMs: null, reason: null } satisfies GmailToken);
    return sub;
  };
  try { await run({ db, google, config, kek, connect }); console.log(`✓ ${name}`); }
  finally { await google.close(); await deleteApp(app); }
}

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped Gmail send emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }

  await scenario('queue → Gmail: one exact message, ledger consumed with the Gmail id, never sent twice', async ({ db, google, config, connect }) => {
    const f = await dailyFixture(db), sender = gmailMailSender({ db, config, env: gEnv });
    const x = await f.offer(); await connect(x.convId);
    const r = await f.run(f.start, { sender });
    assert.equal(r.sent, 1, JSON.stringify(r));
    assert.equal(google.sentRaw.length, 1);
    const mime = decode(google.sentRaw[0]), inbox = (await db.doc(`sanad_postings/${x.a.sourcePostingId}`).get()).data()!.applyEmail;
    assert(mime.startsWith(`To: ${inbox}\r\n`), mime.slice(0, 80));
    assert(mime.includes('Content-Type: application/pdf; name="CV.pdf"'));
    assert(Buffer.from(mime.split('Content-Transfer-Encoding: base64\r\n\r\n')[2].split('\r\n--')[0].replace(/\s/g, ''), 'base64').equals(Buffer.from(x.pdf)));
    const a = await f.allocation(x.a.allocId);
    assert.deepEqual([a.state, a.sendRef], ['consumed', 'gmail:gm-1']);
    assert.equal((await db.doc(`${MAIL_ATTEMPTS}/${x.a.applicationId}`).get()).data()?.state, 'sent');
    await f.run(f.start + 3 * 3_600_000, { sender });
    assert.equal(google.sentRaw.length, 1, 'consumed items are never re-sent');
    assert.equal(google.requests.filter(q => q.path === '/token').length, 1, 'one token refresh for the tick');
  });

  await scenario('no Gmail, revoked grant, KMS down, removed scope → held before authorisation; nothing spent', async ({ db, google, config, kek, connect }) => {
    const f = await dailyFixture(db);
    const none = await f.offer();
    const revoked = await f.offer(); const subRevoked = await connect(revoked.convId); google.grants.get(subRevoked)!.revoked = true;
    const scoped = await f.offer(); const subScoped = await connect(scoped.convId); google.grants.get(subScoped)!.scope = 'openid https://www.googleapis.com/auth/userinfo.email';
    const kmsDown = await f.offer(); await connect(kmsDown.convId);
    const brokenKek = { ...kek, unwrap: async () => { throw Object.assign(new Error('down'), { code: 'kms_unavailable' }); } };
    const r1 = await f.run(f.start, { sender: gmailMailSender({ db, config: { ...config, kek: brokenKek }, env: gEnv }) });
    assert.equal(r1.gmailHeld, 4, JSON.stringify(r1));
    assert.equal((await readGmailToken(db, kmsDown.convId))?.status, 'connected', 'an outage never disconnects');
    const r2 = await f.run(f.start + 60_000, { sender: gmailMailSender({ db, config, env: gEnv }) });
    assert.equal(r2.sent, 1, 'the KMS-down customer sends once KMS is back');
    for (const c of [none, revoked, scoped]) {
      const a = await f.allocation(c.a.allocId);
      assert.deepEqual([a.state, a.authFence, a.needsReview], ['reserved', 0, false], 'never authorised');
    }
    assert.deepEqual(['disconnected', 'invalid_grant', null], [(await readGmailToken(db, revoked.convId))!.status,
      (await readGmailToken(db, revoked.convId))!.reason, (await readGmailToken(db, revoked.convId))!.sealed]);
    assert.equal((await readGmailToken(db, scoped.convId))?.reason, 'scope_removed');
    assert.equal(google.sentRaw.length, 1);
  });

  await scenario('5xx, dropped connection and timeout are ambiguous → review, never retried; 4xx is definite', async ({ db, google, config, connect }) => {
    const f = await dailyFixture(db), sender = (timeout = 30_000) => gmailMailSender({ db, config, env: gEnv, sendTimeoutMs: timeout });
    const cases = [
      { script: { status: 500, body: { error: { code: 500 } } }, code: 'gmail_500', timeout: 30_000 },
      { script: { status: 200, hangUp: true }, code: 'gmail_network', timeout: 30_000 },
      { script: { status: 200, delayMs: 600, body: { id: 'late' } }, code: 'gmail_network', timeout: 200 },
    ];
    for (const c of cases) {
      f.setClock(f.start);
      const x = await f.offer(); await connect(x.convId);
      google.script(SEND, c.script);
      const r = await f.run(f.start, { sender: sender(c.timeout) });
      assert.equal(r.needsReview, 1, `${c.code} ${JSON.stringify(r)}`);
      const a = await f.allocation(x.a.allocId);
      assert.deepEqual([a.state, a.needsReview], ['authorised', true]);
      assert.deepEqual([(await db.doc(`${MAIL_ATTEMPTS}/${x.a.applicationId}`).get()).data()?.state,
        (await db.doc(`${MAIL_ATTEMPTS}/${x.a.applicationId}`).get()).data()?.code], ['ambiguous', c.code]);
      const before = google.requests.filter(q => q.path === SEND).length;
      await f.run(f.start + 3 * 3_600_000, { sender: sender() });
      assert.equal(google.requests.filter(q => q.path === SEND).length, before, 'review items are never retried automatically');
    }
    f.setClock(f.start);
    const y = await f.offer(); await connect(y.convId);
    google.script(SEND, { status: 400, body: { error: { code: 400, errors: [{ reason: 'invalidArgument' }] } } });
    const r = await f.run(f.start, { sender: sender() });
    assert.equal(r.failed, 1);
    const a = await f.allocation(y.a.allocId);
    assert.deepEqual([a.state, a.releaseReason], ['released', 'send_failed']);
    assert.equal((await db.doc(`${MAIL_ATTEMPTS}/${y.a.applicationId}`).get()).data()?.code, 'gmail_400_invalidArgument');
    // gmail.send removed in the Google account while the access token was cached: disconnect, don't keep failing.
    f.setClock(f.start);
    const z = await f.offer(); await connect(z.convId);
    google.script(SEND, { status: 403, body: { error: { code: 403, errors: [{ reason: 'insufficientPermissions' }] } } });
    assert.equal((await f.run(f.start, { sender: sender() })).failed, 1);
    assert.deepEqual([(await readGmailToken(db, z.convId))?.status, (await readGmailToken(db, z.convId))?.reason], ['disconnected', 'scope_removed']);
  });

  await scenario('direct sender: two concurrent sends of one application → exactly one Gmail call', async ({ db, google, config, connect }) => {
    const convId = 'gateway_directsendcustomer0001'; await connect(convId);
    const pdf = Buffer.from('%PDF-1.7 synthetic'), sender = gmailMailSender({ db, config, env: gEnv });
    const m: SanadMailMessage = { applicationId: 'synthetic-app-1', to: 'hr@employer.test', subject: 'وظيفة', body: 'مرفق', scope: 'live',
      attachment: { fileId: 'f', fileName: 'CV.pdf', sha256: mailHash(pdf), bytes: pdf } };
    assert.deepEqual(await sender.preflight!(convId, 'live'), { ok: true });
    const results = await Promise.all([sender.send(convId, m), sender.send(convId, m)]);
    assert.deepEqual(results.map(r => r.result).sort(), ['ambiguous', 'sent']);
    assert.equal(google.sentRaw.length, 1);
    assert.deepEqual(await sender.send(convId, { ...m, attachment: { ...m.attachment, bytes: Buffer.from('%PDF-other') } }),
      { result: 'failed_definite', code: 'attachment_mismatch' });
    assert.deepEqual(await sender.send(convId, { ...m, applicationId: 'synthetic-app-2', to: 'x@y.test\r\nBcc: z@evil.test' }),
      { result: 'failed_definite', code: 'invalid_recipient' });
    assert.equal(google.sentRaw.length, 1);
  });

  await scenario('staff test scope: only the staff test inbox, and none configured = held', async ({ db, google, config, connect }) => {
    const convId = 'gateway_stafftestcustomer0001'; await connect(convId);
    const pdf = Buffer.from('%PDF-1.7 synthetic');
    const m: SanadMailMessage = { applicationId: 'synthetic-test-1', to: 'real-employer@company.test', subject: 'Test', body: 'Test', scope: 'test',
      attachment: { fileId: 'f', fileName: 'CV.pdf', sha256: mailHash(pdf), bytes: pdf } };
    const without = gmailMailSender({ db, config, env: gEnv });
    assert.deepEqual(await without.preflight!(convId, 'test'), { ok: false, code: 'no_test_inbox' });
    assert.deepEqual(await without.send(convId, m), { result: 'failed_definite', code: 'no_test_inbox' });
    const withInbox = gmailMailSender({ db, config, env: { ...gEnv, SANAD_GMAIL_TEST_INBOXES: 'Staff.Inbox@Example.test, bad' } });
    assert.deepEqual(await withInbox.preflight!(convId, 'test'), { ok: true });
    assert.equal((await withInbox.send(convId, m)).result, 'sent');
    const mime = decode(google.sentRaw[0]);
    assert(mime.startsWith('To: Staff.Inbox@example.test\r\n') && !mime.includes('real-employer'), mime.slice(0, 60));
  });
}

main().catch((error) => { console.error(error); console.error('Gmail send emulator suite failed'); process.exitCode = 1; });
