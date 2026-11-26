import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { mailHash, type SanadMailMessage, type SanadMailSender } from '../sanad/daily/sender';
import { readGmailConfig, type GmailConfig } from '../sanad/gmail/config';
import { OAUTH, readGmailToken, SANAD_GMAIL_SCOPES, type GmailToken } from '../sanad/gmail/oauth';
import { gmailMailSender, MAIL_ATTEMPTS } from '../sanad/gmail/sender';
import { setCustomerKill } from '../sanad/safety/kill';
import { sealSecret, tokenAad } from '../sanad/gmail/token-crypto';
import { dailyFixture, env as dailyEnv } from './sanad-daily-fixtures';
import { afterMailAttemptWrite, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, fakeKek, startFakeGoogle, type FakeGoogle } from './sanad-gmail-fixtures';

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

  await scenario('disconnect after preflight before sender token read preserves approval and reconnect sends later', async ({ db, google, config, connect }) => {
    const f = await dailyFixture(db), x = await f.offer(); await connect(x.convId);
    const approvedAtMs = (await f.allocation(x.a.allocId)).approvedAtMs;
    const transport = gmailMailSender({ db, config, env: gEnv });
    const preflight = gmailMailSender({ db, config, env: gEnv });
    let disconnect = true;
    const sender: SanadMailSender = { ...transport, preflight: async (owner, scope) => {
      const ready = await preflight.preflight!(owner, scope);
      if (disconnect) {
        disconnect = false;
        await db.doc(`${OAUTH.tokens}/${owner}`).update({ status: 'disconnected', sealed: null });
      }
      return ready;
    } };
    await f.run(f.start, { sender });
    const held = await f.allocation(x.a.allocId);
    assert.notEqual(approvedAtMs, null);
    assert.deepEqual([held.state, held.approvedAtMs, held.releaseReason, held.needsReview], ['reserved', approvedAtMs, null, false]);
    assert.equal((await f.sendState(x.convId)).attemptsToday, 0);
    assert.equal((await db.doc(`${MAIL_ATTEMPTS}/${x.a.applicationId}`).get()).exists, false);
    assert.equal(google.requests.filter(r => r.path === SEND).length, 0);
    await connect(x.convId);
    assert.equal((await f.run(f.start + 60_000, { sender })).sent, 1);
    assert.equal((await f.allocation(x.a.allocId)).state, 'consumed');
    assert.equal(google.requests.filter(r => r.path === SEND).length, 1);
  });

  await scenario('attempt document outage before Gmail HTTP waits with approval and refunds pacing', async ({ db, google, config, connect }) => {
    const f = await dailyFixture(db), x = await f.offer(); await connect(x.convId);
    const approvedAtMs = (await f.allocation(x.a.allocId)).approvedAtMs;
    const unavailable = new Proxy(db, { get(target, key) {
      if (key === 'runTransaction') return async () => { throw new Error('synthetic attempt write outage'); };
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    const sender = gmailMailSender({ db: unavailable, config, env: gEnv });
    await f.run(f.start, { sender });
    const held = await f.allocation(x.a.allocId);
    assert.deepEqual([held.state, held.approvedAtMs, held.needsReview, held.releaseReason], ['reserved', approvedAtMs, false, null]);
    assert.equal((await f.sendState(x.convId)).attemptsToday, 0);
    assert.equal(google.sentRaw.length, 0);
    assert.equal((await f.run(f.start + 60_000, { sender: gmailMailSender({ db, config, env: gEnv }) })).sent, 1);
  });

  async function lateControl(name: string, stage: 'token' | 'attempt', control: 'kill' | 'STOP' | 'disconnect' | 'replace') {
    await scenario(name, async ({ db, google, config, connect }) => {
      const f = await dailyFixture(db), x = await f.offer(); await connect(x.convId);
      const approvedAtMs = (await f.allocation(x.a.allocId)).approvedAtMs;
      let changed = false;
      const flip = async () => {
        if (changed) return;
        changed = true;
        assert.equal((await f.allocation(x.a.allocId)).state, 'authorised');
        if (control === 'kill') await setCustomerKill(db, { convId: x.convId, killed: true, reason: 'quality', by: 'slot-b', nowMs: f.start });
        if (control === 'STOP') await db.doc(`gateway_conversations/${x.gatewayId}`).update({ 'sanad.stopInboundAtMs': f.start });
        if (control === 'disconnect') await db.doc(`${OAUTH.tokens}/${x.convId}`).update({ status: 'disconnected', sealed: null });
        if (control === 'replace') await db.doc(`${OAUTH.tokens}/${x.convId}`).update({ generation: 2, subHash: 'replacement-grant' });
      };
      const transport = gmailMailSender({
        db: stage === 'attempt' ? afterMailAttemptWrite(db, flip) : db, env: gEnv,
        config: stage === 'token' ? { ...config, fetchImpl: async (...args) => {
          const response = await config.fetchImpl(...args);
          if (String(args[0]).endsWith('/token')) await flip();
          return response;
        } } : config,
      });
      // A separate preflight cache forces send() to await a fresh token after ledger authorisation.
      const preflight = gmailMailSender({ db, config, env: gEnv });
      const sender: SanadMailSender = { ...transport, preflight: (owner, scope) => preflight.preflight!(owner, scope) };
      await f.run(f.start, { sender });
      assert(changed); assert.equal(google.requests.filter(r => r.path === SEND).length, 0);
      assert.equal((await db.doc(`${MAIL_ATTEMPTS}/${x.a.applicationId}`).get()).data()?.state, 'aborted');
      const a = await f.allocation(x.a.allocId);
      assert.equal(a.state, control === 'STOP' ? 'released' : 'reserved');
      if (control !== 'STOP') {
        assert.notEqual(approvedAtMs, null); assert.equal(a.approvedAtMs, approvedAtMs);
        assert.equal(a.releaseReason, null); assert.equal(a.needsReview, false);
        assert.equal((await f.sendState(x.convId)).attemptsToday, 0);
      }
      if (control === 'kill') {
        assert(a.approvedAtMs !== null);
        await setCustomerKill(db, { convId: x.convId, killed: false, reason: 'quality', by: 'slot-b', nowMs: f.start });
        assert.equal((await f.run(f.start, { sender })).sent, 1, 'a definitely aborted attempt can resume after lift');
        assert.equal(google.requests.filter(r => r.path === SEND).length, 1);
      }
    });
  }
  await lateControl('customer kill committed during Gmail token wait prevents HTTP and resumes after lift', 'token', 'kill');
  await lateControl('gateway STOP committed during Gmail attempt write prevents the HTTP request', 'attempt', 'STOP');
  await lateControl('Gmail disconnect during send preserves the approved reserved allocation', 'token', 'disconnect');
  await lateControl('Gmail grant replacement during send preserves the approved reserved allocation', 'attempt', 'replace');

  await scenario('throwing final queue check preserves approval and returns the allocation to reserved', async ({ db, google, config, connect }) => {
    const f = await dailyFixture(db), x = await f.offer(); await connect(x.convId);
    const approvedAtMs = (await f.allocation(x.a.allocId)).approvedAtMs;
    const runtimeFresh = f.deps.runtimeFresh!;
    let failNextCheck = false, thrown = false;
    f.deps.runtimeFresh = async () => {
      if (failNextCheck) { failNextCheck = false; thrown = true; throw new Error('synthetic transient Firestore error'); }
      return runtimeFresh();
    };
    const sender = gmailMailSender({ db: afterMailAttemptWrite(db, async () => {
      if (!thrown) failNextCheck = true;
    }), config, env: gEnv });
    await f.run(f.start, { sender });
    assert(thrown); assert.equal(google.requests.filter(r => r.path === SEND).length, 0);
    assert.equal((await db.doc(`${MAIL_ATTEMPTS}/${x.a.applicationId}`).get()).data()?.state, 'aborted');
    const a = await f.allocation(x.a.allocId);
    assert.equal(a.state, 'reserved'); assert.notEqual(approvedAtMs, null); assert.equal(a.approvedAtMs, approvedAtMs);
    assert.equal(a.releaseReason, null); assert.equal(a.needsReview, false);
    assert.equal((await f.sendState(x.convId)).attemptsToday, 0);
    assert.equal((await f.run(f.start, { sender })).sent, 1);
    assert.equal(google.requests.filter(r => r.path === SEND).length, 1);
  });

  await scenario('throwing final authorisation records a definite abort without any Gmail HTTP call', async ({ db, google, config, connect }) => {
    const convId = 'gateway_throwingcallback0001'; await connect(convId);
    const sender = gmailMailSender({ db, config, env: gEnv }), pdf = Buffer.from('%PDF-fake');
    const result = await sender.send(convId, { applicationId: 'throwing-authorisation', to: 'hr@example.test', subject: 'fake', body: 'fake', scope: 'live',
      attachment: { fileId: 'fake', fileName: 'CV.pdf', sha256: mailHash(pdf), bytes: pdf } }, () => { throw new Error('control read failed'); });
    assert.equal(result.result, 'aborted'); assert.equal(google.sentRaw.length, 0);
    assert.equal((await db.doc(`${MAIL_ATTEMPTS}/throwing-authorisation`).get()).data()?.state, 'aborted');
  });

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
    assert.equal((await sender.preflight!(convId, 'live')).ok, true);
    const results = await Promise.all([sender.send(convId, m, async () => true), sender.send(convId, m, async () => true)]);
    assert.deepEqual(results.map(r => r.result).sort(), ['ambiguous', 'sent']);
    assert.equal(google.sentRaw.length, 1);
    assert.deepEqual(await sender.send(convId, { ...m, attachment: { ...m.attachment, bytes: Buffer.from('%PDF-other') } }, async () => true),
      { result: 'failed_definite', code: 'attachment_mismatch' });
    assert.deepEqual(await sender.send(convId, { ...m, applicationId: 'synthetic-app-2', to: 'x@y.test\r\nBcc: z@evil.test' }, async () => true),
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
    assert.deepEqual(await without.send(convId, m, async () => true), { result: 'failed_definite', code: 'no_test_inbox' });
    const withInbox = gmailMailSender({ db, config, env: { ...gEnv, SANAD_GMAIL_TEST_INBOXES: 'Staff.Inbox@Example.test, bad' } });
    assert.equal((await withInbox.preflight!(convId, 'test')).ok, true);
    assert.equal((await withInbox.send(convId, m, async () => true)).result, 'sent');
    const mime = decode(google.sentRaw[0]);
    assert(mime.startsWith('To: Staff.Inbox@example.test\r\n') && !mime.includes('real-employer'), mime.slice(0, 60));
  });
}

main().catch((error) => { console.error(error); console.error('Gmail send emulator suite failed'); process.exitCode = 1; });
