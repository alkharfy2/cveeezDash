import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { initialFunnelState } from '../sanad/funnel/engine';
import { conversationIdFor, numberHashFor } from '../sanad/funnel/ids';
import { ensureConversation } from '../sanad/funnel/store';
import { readGmailConfig, type GmailConfig } from '../sanad/gmail/config';
import { afterGmailConnected } from '../sanad/gmail/notify';
import { GMAIL_DISCONNECTED, GMAIL_NOT_ALLOWED, GMAIL_NOT_CONNECTED } from '../sanad/gmail/commands';
import { GMAIL_BEFORE_APPLY } from '../sanad/funnel/copy';
import { createReviewerSession, REVIEWER_CONFIG, reviewerOwnerId, updateReviewerKey } from '../sanad/gmail/reviewer-access';
import { cleanupReviewerGrants, reviewerSend } from '../sanad/gmail/reviewer';
import { gmailAdminView, SMOKE_DAILY_LIMIT, staffSmokeSend } from '../sanad/gmail/smoke';
import { runFunnelTurn } from '../sanad/funnel/runner';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import {
  completeConnect, inspectConnectLink, issueConnectLink, markDisconnected, MAX_STARTS_PER_LINK, OAUTH, OAUTH_STATE_TTL_MS,
  readGmailToken, retryPendingRevokes, revokeGmail, staffOwnerId, startConnect,
} from '../sanad/gmail/oauth';
import { openSecret, tokenAad } from '../sanad/gmail/token-crypto';
import { MAIL_ATTEMPTS } from '../sanad/gmail/sender';
import { afterMailAttemptWrite, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, fakeIdToken, fakeKek, startFakeGoogle, type FakeGoogle } from './sanad-gmail-fixtures';

// C2 (L3): the whole connect flow against the Firestore emulator and a loopback Google.
const nowMs = Date.parse('2026-11-24T10:00:00Z');
const env = { NODE_ENV: 'test', SANAD_ENABLED: 'true', SANAD_ID_PEPPER: 'synthetic-gmail-pepper-'.repeat(3),
  SANAD_FILE_LINK_KEY: Buffer.alloc(32, 61).toString('base64'), SANAD_FILE_LINK_KEY_ID: 'synthetic',
  SANAD_GOOGLE_CLIENT_ID: FAKE_CLIENT_ID, SANAD_GOOGLE_CLIENT_SECRET: FAKE_CLIENT_SECRET };
const runtime = { enabled: true, killed: false, dryRun: true };
const CHROME = 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const FB = 'Mozilla/5.0 (Linux; Android 14; SM-A546E Build/UP1A; wv) AppleWebKit/537.36 Version/4.0 Chrome/131.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/489.0;]';

async function fixture(db: Firestore, google: FakeGoogle) {
  const kek = fakeKek();
  const config = readGmailConfig(env, { kek, endpoints: { auth: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: `${google.url}/token`, revoke: `${google.url}/revoke`, gmail: google.url } })!;
  assert(config);
  let serial = 0;
  const chatKeys = new Map<string, string>();
  async function customer(patch: Record<string, unknown> = {}) {
    const chatKey = `synthetic-gmail-${++serial}`, convId = conversationIdFor('sim', chatKey, env);
    chatKeys.set(convId, chatKey);
    await ensureConversation(db, { convId, transport: 'sim', numberHash: numberHashFor(chatKey, env), nowMs: nowMs - 1000,
      synthetic: true, sim: { staffUid: 'synthetic-staff', label: chatKey } });
    const state = { ...initialFunnelState({ nowMs: nowMs - 1000, synthetic: true }), stage: 'active' as const,
      consent: { version: 'test', atMs: nowMs - 1000, inboundId: `c${serial}`, reply: '1' },
      paid: { activationId: `a${serial}`, by: 'staff', atMs: nowMs - 1000 },
      applyConsent: { version: 'test', decision: 'granted' as const, atMs: nowMs - 1000, inboundId: `p${serial}`, reply: '1' }, ...patch };
    await db.doc(`sanad_conversations/${convId}`).update({ state });
    await db.doc(`sanad_subscriptions/${convId}`).set({ status: 'active', endsAtMs: nowMs + 86_400_000 });
    return convId;
  }
  const tokenOf = (url: string) => url.split('/connect/')[1];
  async function begin(ownerId: string, at = nowMs, ua = CHROME) {
    const url = await issueConnectLink(db, ownerId, { env, nowMs: at, config });
    assert(url, 'link issued');
    const start = await startConnect(db, tokenOf(url), { env, nowMs: at, config, userAgent: ua });
    assert.equal(start.kind, 'redirect');
    if (start.kind !== 'redirect') throw new Error('unreachable');
    const google = new URL(start.url);
    return { url, token: tokenOf(url), start, state: google.searchParams.get('state')!, challenge: google.searchParams.get('code_challenge')!, params: google.searchParams };
  }
  const finish = (state: string, cookie: string, code: string | null, at = nowMs + 5000, error: string | null = null) =>
    completeConnect(db, { state, code, error, cookie }, { env, nowMs: at, config });
  const say = (convId: string, text: string, at = nowMs) => runFunnelTurn({ db, blobStore: memoryBlobStore(), env, runtime, nowMs: at, gmail: config,
    llm: { providersFor: () => [], transcribersFor: () => [] }, search: null }, { transport: 'sim', chatKey: chatKeys.get(convId)!,
    numberKey: chatKeys.get(convId)!, synthetic: true, sim: { staffUid: 'synthetic-staff', label: chatKeys.get(convId)! },
    input: { kind: 'inbound', adLead: false, message: { id: `m${++serial}`, atMs: at, kind: 'text', text, file: null } } });
  return { db, google, config, kek, customer, begin, finish, tokenOf, say };
}

async function scenario(name: string, run: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
  const projectId = `demo-gmail-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId);
  const google = await startFakeGoogle({ redirectUri: 'https://sanad.cveeez.net/api/sanad/oauth/callback' });
  try { await run(await fixture(getFirestore(app), google)); console.log(`✓ ${name}`); }
  finally { await google.close(); await deleteApp(app); }
}

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped Gmail OAuth emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }

  await scenario('reviewer: concurrent cap, self-send despite staff inbox, isolated counters and 24-hour cleanup', async f => {
    await updateReviewerKey(f.db, 'SyntheticAdmin', 'rotate', nowMs);
    const key = (await f.db.doc(REVIEWER_CONFIG).get()).data()!.key;
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) { const id = await createReviewerSession(f.db, key, nowMs); assert(id); ids.push(id); }
    const flows = [];
    for (const id of ids) flows.push(await f.begin(reviewerOwnerId(id)!));
    const outcomes = await Promise.all(flows.map((b, i) => f.finish(b.state, b.start.cookie,
      f.google.issueCode({ challenge: b.challenge, sub: String(9100 + i), email: `reviewer${i}@example.test` }))));
    assert.equal(outcomes.filter(o => o.result === 'connected').length, 3);
    assert.equal(outcomes.filter(o => o.result === 'busy').length, 1);
    const index = outcomes.findIndex(o => o.result === 'connected'), id = ids[index], owner = reviewerOwnerId(id)!;
    assert.equal((await reviewerSend(f.db, id, { config: f.config, env: { ...env, SANAD_GMAIL_TEST_INBOXES: 'staff@example.test' }, nowMs: nowMs + 6000 })).status, 'sent');
    assert(Buffer.from(f.google.sentRaw[0], 'base64url').toString('utf8').startsWith(`To: reviewer${index}@example.test\r\n`));
    const view = await gmailAdminView(f.db, 'SyntheticAdmin', { config: f.config, env, nowMs });
    assert.equal(view.counts.connected, 0, 'reviewer grants are excluded from admin customer/staff totals');
    for (const collection of ['sanad_conversations', 'sanad_subscriptions', 'sanad_allocations', 'sanad_sales', 'sanad_seats', 'sanad_outbox', 'sanad_alloc_customer_day']) {
      assert.equal((await f.db.collection(collection).get()).size, 0, collection);
    }
    assert.equal(await cleanupReviewerGrants(f.db, { config: f.config, nowMs: nowMs + 86_400_000 + 6000 }), 3);
    assert.equal((await readGmailToken(f.db, owner))?.sealed, null);
  });

  for (const control of ['kill', 'disconnect', 'replace'] as const) {
    await scenario(`reviewer final boundary refuses ${control} after attempt write`, async f => {
      await updateReviewerKey(f.db, 'SyntheticAdmin', 'rotate', nowMs);
      const id = await createReviewerSession(f.db, (await f.db.doc(REVIEWER_CONFIG).get()).data()!.key, nowMs); assert(id);
      const owner = reviewerOwnerId(id)!, b = await f.begin(owner);
      assert.equal((await f.finish(b.state, b.start.cookie, f.google.issueCode({ challenge: b.challenge, sub: '9199' }))).result, 'connected');
      let changed = false;
      const db = afterMailAttemptWrite(f.db, async () => {
        if (changed || !(await f.db.collection(MAIL_ATTEMPTS).where('convId', '==', owner).get()).docs.some(d => d.data().state === 'sending')) return;
        changed = true;
        if (control === 'kill') await f.db.doc('sanad_config/runtime').set({ killed: true });
        if (control === 'disconnect') await f.db.doc(`${OAUTH.tokens}/${owner}`).update({ status: 'disconnected', sealed: null });
        if (control === 'replace') await f.db.doc(`${OAUTH.tokens}/${owner}`).update({ generation: 2, subHash: 'replacement' });
      });
      assert.equal((await reviewerSend(db, id, { config: f.config, env, nowMs: nowMs + 6000 })).status, 'failed');
      assert(changed); assert.equal(f.google.sentRaw.length, 0);
    });
  }

  await scenario('happy path: PKCE + exact scopes → sealed token bound to the owner; link, state and replays spent', async f => {
    const convId = await f.customer(), b = await f.begin(convId);
    assert.deepEqual(Object.fromEntries([...b.params].filter(([k]) => !['state', 'code_challenge'].includes(k))), {
      client_id: FAKE_CLIENT_ID, redirect_uri: 'https://sanad.cveeez.net/api/sanad/oauth/callback', response_type: 'code',
      scope: 'openid email https://www.googleapis.com/auth/gmail.send', access_type: 'offline', prompt: 'consent', code_challenge_method: 'S256' });
    assert(b.url.startsWith('https://sanad.cveeez.net/connect/'));
    const code = f.google.issueCode({ challenge: b.challenge, email: 'Customer.A@gmail.com' });
    const r = await f.finish(b.state, b.start.kind === 'redirect' ? b.start.cookie : '', code);
    assert.deepEqual(r, { result: 'connected', kind: 'customer', ownerId: convId, email: 'customer.a@gmail.com' });
    const t = (await readGmailToken(f.db, convId))!;
    assert.equal(t.status, 'connected'); assert.equal(t.generation, 1); assert.equal(t.email, 'customer.a@gmail.com');
    assert.equal(await openSecret(f.kek, t.sealed, tokenAad('gmail_refresh', convId)), 'rt-1');
    assert.equal(await openSecret(f.kek, t.sealed, tokenAad('gmail_refresh', 'sim_someoneelse12345')).catch(e => e.code), 'tamper');
    assert(!JSON.stringify(t).includes('rt-1'), 'refresh token stored sealed only');
    assert.equal(await inspectConnectLink(f.db, b.token, { env, nowMs: nowMs + 6000 }), null, 'link consumed by success');
    const replay = await f.finish(b.state, b.start.kind === 'redirect' ? b.start.cookie : '', f.google.issueCode({ challenge: b.challenge }));
    assert.equal(replay.result, 'invalid', 'state is single-use');
    const events = await f.db.collection(OAUTH.events).where('ownerId', '==', convId).get();
    assert.deepEqual(events.docs.map(d => [d.data().kind, d.data().emailDomain]), [['connected', 'gmail.com']]);
  });

  await scenario('CSRF and cross-customer: a foreign cookie never completes and never burns the state', async f => {
    const a = await f.customer(), b = await f.customer();
    const flowA = await f.begin(a), flowB = await f.begin(b);
    if (flowA.start.kind !== 'redirect' || flowB.start.kind !== 'redirect') throw new Error('unreachable');
    const code = f.google.issueCode({ challenge: flowA.challenge });
    assert.equal((await f.finish(flowA.state, flowB.start.cookie, code)).result, 'invalid');
    assert.equal((await f.finish(flowA.state, 'x'.repeat(43), code)).result, 'invalid');
    assert.equal((await f.finish(flowA.state, null as unknown as string, code)).result, 'invalid');
    assert.equal(await readGmailToken(f.db, a), null);
    const ok = await f.finish(flowA.state, flowA.start.cookie, f.google.issueCode({ challenge: flowA.challenge }));
    assert.equal(ok.result, 'connected');
    assert.equal(await readGmailToken(f.db, b), null, 'B untouched');
    // A wrong PKCE challenge (code issued for B's flow) fails at Google.
    const wrong = await f.finish(flowB.state, flowB.start.cookie, f.google.issueCode({ challenge: flowA.challenge }));
    assert.equal(wrong.result, 'error');
  });

  await scenario('granular consent without gmail.send → refused and the new grant revoked; a live same-account grant survives', async f => {
    const convId = await f.customer(), first = await f.begin(convId);
    if (first.start.kind !== 'redirect') throw new Error('unreachable');
    const partial = await f.finish(first.state, first.start.cookie, f.google.issueCode({ challenge: first.challenge,
      scope: 'openid https://www.googleapis.com/auth/userinfo.email', sub: '200' }));
    assert.equal(partial.result, 'scope');
    assert.equal(f.google.grants.get('200')?.revoked, true, 'partial grant revoked');
    assert.equal(await readGmailToken(f.db, convId), null);
    // The same link still works (only success consumes it); connect properly with account 300.
    const again = await startConnect(f.db, first.token, { env, nowMs, config: f.config, userAgent: CHROME });
    if (again.kind !== 'redirect') throw new Error('link should still be live');
    const state = new URL(again.url).searchParams.get('state')!, challenge = new URL(again.url).searchParams.get('code_challenge')!;
    assert.equal((await f.finish(state, again.cookie, f.google.issueCode({ challenge, sub: '300' }))).result, 'connected');
    // Later the customer re-opens a new link with the SAME account and unticks gmail.send: refused, grant 300 kept.
    const later = await f.begin(convId, nowMs + 60_000);
    if (later.start.kind !== 'redirect') throw new Error('unreachable');
    const r = await f.finish(later.state, later.start.cookie, f.google.issueCode({ challenge: later.challenge, sub: '300',
      scope: 'openid https://www.googleapis.com/auth/userinfo.email' }), nowMs + 65_000);
    assert.equal(r.result, 'scope');
    assert.equal(f.google.grants.get('300')?.revoked, false, 'never revoke the grant behind the live connection');
    assert.equal((await readGmailToken(f.db, convId))?.status, 'connected');
  });

  await scenario('subscription ends during Google exchange before publication', async f => {
    const id = await f.customer(), b = await f.begin(id);
    const fetch = f.config.fetchImpl;
    f.config.fetchImpl = async (url, init) => {
      const response = await fetch(url, init);
      if (String(url) === f.config.endpoints.token) await f.db.doc(`sanad_subscriptions/${id}`).update({ status: 'ended' });
      return response;
    };
    const code = f.google.issueCode({ challenge: b.challenge, sub: '432' });
    assert.notEqual((await f.finish(b.state, b.start.cookie, code)).result, 'connected');
    assert.equal(await readGmailToken(f.db, id), null);
    assert.equal(f.google.grants.get('432')?.revoked, true);
  });

  await scenario('reconnect: same Google account keeps its grant; a different account revokes the old one', async f => {
    const convId = await f.customer();
    const one = await f.begin(convId);
    if (one.start.kind !== 'redirect') throw new Error('unreachable');
    await f.finish(one.state, one.start.cookie, f.google.issueCode({ challenge: one.challenge, sub: '400' }));
    const two = await f.begin(convId, nowMs + 1000);
    if (two.start.kind !== 'redirect') throw new Error('unreachable');
    assert.equal((await f.finish(two.state, two.start.cookie, f.google.issueCode({ challenge: two.challenge, sub: '400' }), nowMs + 2000)).result, 'connected');
    assert.equal(f.google.grants.get('400')?.revoked, false);
    assert.equal((await readGmailToken(f.db, convId))?.generation, 2);
    const three = await f.begin(convId, nowMs + 3000);
    if (three.start.kind !== 'redirect') throw new Error('unreachable');
    assert.equal((await f.finish(three.state, three.start.cookie, f.google.issueCode({ challenge: three.challenge, sub: '500', email: 'other@gmail.com' }), nowMs + 4000)).result, 'connected');
    assert.equal(f.google.grants.get('400')?.revoked, true, 'replaced account revoked');
    assert.equal((await readGmailToken(f.db, convId))?.email, 'other@gmail.com');
  });

  await scenario('denied, expired state, missing refresh token, bad id_token, STOP in between', async f => {
    const convId = await f.customer();
    const d = await f.begin(convId);
    if (d.start.kind !== 'redirect') throw new Error('unreachable');
    assert.equal((await f.finish(d.state, d.start.cookie, null, nowMs + 1000, 'access_denied')).result, 'denied');
    assert.equal((await f.finish(d.state, d.start.cookie, f.google.issueCode({ challenge: d.challenge }))).result, 'invalid', 'denied state spent');
    const e = await f.begin(convId, nowMs + 2000);
    if (e.start.kind !== 'redirect') throw new Error('unreachable');
    assert.equal((await f.finish(e.state, e.start.cookie, f.google.issueCode({ challenge: e.challenge }), nowMs + 2000 + OAUTH_STATE_TTL_MS)).result, 'expired');
    const n = await f.begin(convId, nowMs + 3000);
    if (n.start.kind !== 'redirect') throw new Error('unreachable');
    assert.equal((await f.finish(n.state, n.start.cookie, f.google.issueCode({ challenge: n.challenge, omitRefresh: true, sub: '600' }), nowMs + 4000)).result, 'error');
    assert.equal(f.google.grants.get('600')?.revoked, true);
    const i = await f.begin(convId, nowMs + 5000);
    if (i.start.kind !== 'redirect') throw new Error('unreachable');
    assert.equal((await f.finish(i.state, i.start.cookie, f.google.issueCode({ challenge: i.challenge, sub: '700',
      idToken: { iss: 'https://accounts.google.com', aud: 'someone-else', sub: '700', email: 'x@gmail.com', email_verified: true, exp: 9e9 } }), nowMs + 6000)).result, 'error');
    const s = await f.begin(convId, nowMs + 7000);
    if (s.start.kind !== 'redirect') throw new Error('unreachable');
    await f.db.doc(`sanad_conversations/${convId}`).update({ 'state.stoppedAtMs': nowMs + 7500, 'state.stage': 'stopped' });
    assert.equal((await f.finish(s.state, s.start.cookie, f.google.issueCode({ challenge: s.challenge, sub: '800' }), nowMs + 8000)).result, 'invalid');
    assert.equal(await readGmailToken(f.db, convId), null, 'nothing stored for a stopped customer');
    assert.equal(await issueConnectLink(f.db, convId, { env, nowMs: nowMs + 9000, config: f.config }), null);
  });

  await scenario('eligibility, link rotation, embedded browsers, start cap, kill switch', async f => {
    assert.equal(await issueConnectLink(f.db, await f.customer({ applyConsent: { version: 't', decision: 'refused', atMs: 1, inboundId: 'r', reply: '2' } }), { env, nowMs, config: f.config }), null);
    assert.equal(await issueConnectLink(f.db, await f.customer({ paid: null }), { env, nowMs, config: f.config }), null);
    assert.equal(await issueConnectLink(f.db, 'gateway_unknownconversation123', { env, nowMs, config: f.config }), null);
    const convId = await f.customer();
    const first = await issueConnectLink(f.db, convId, { env, nowMs, config: f.config });
    const second = await issueConnectLink(f.db, convId, { env, nowMs: nowMs + 1, config: f.config });
    assert.equal(await inspectConnectLink(f.db, f.tokenOf(first!), { env, nowMs: nowMs + 2 }), null, 'rotated');
    assert(await inspectConnectLink(f.db, f.tokenOf(second!), { env, nowMs: nowMs + 2 }));
    assert.equal(await inspectConnectLink(f.db, f.tokenOf(second!), { env, nowMs: nowMs + 86_400_001 }), null, '24 h');
    const embedded = await startConnect(f.db, f.tokenOf(second!), { env, nowMs, config: f.config, userAgent: FB });
    assert.deepEqual(embedded, { kind: 'embedded', platform: 'android' });
    assert.equal((await f.db.collection(OAUTH.states).get()).size, 0, 'embedded start writes nothing');
    for (let i = 0; i < MAX_STARTS_PER_LINK; i++) {
      assert.equal((await startConnect(f.db, f.tokenOf(second!), { env, nowMs, config: f.config, userAgent: CHROME })).kind, 'redirect');
    }
    assert.equal((await startConnect(f.db, f.tokenOf(second!), { env, nowMs, config: f.config, userAgent: CHROME })).kind, 'invalid');
    const third = await issueConnectLink(f.db, convId, { env, nowMs, config: f.config });
    await f.db.doc('sanad_config/runtime').set({ killed: true });
    assert.equal((await startConnect(f.db, f.tokenOf(third!), { env, nowMs, config: f.config, userAgent: CHROME })).kind, 'invalid');
    assert.equal(await issueConnectLink(f.db, convId, { env, nowMs, config: f.config }), null);
  });

  await scenario('revoke: Google first, hashed proof kept; KMS down → pending → retried; disconnect fenced by generation', async f => {
    const convId = await f.customer(), b = await f.begin(convId);
    if (b.start.kind !== 'redirect') throw new Error('unreachable');
    await f.finish(b.state, b.start.cookie, f.google.issueCode({ challenge: b.challenge, sub: '900' }));
    assert.equal(await markDisconnected(f.db, convId, { generation: 7, reason: 'invalid_grant', nowMs }), false);
    const downKek = { ...f.kek, id: f.kek.id, unwrap: () => Promise.reject(Object.assign(new Error('down'), { code: 'kms_unavailable' })) };
    const down: GmailConfig = { ...f.config, kek: downKek };
    assert.equal(await revokeGmail(f.db, convId, { config: down, nowMs, reason: 'customer' }), 'pending');
    assert.equal((await readGmailToken(f.db, convId))?.status, 'revoke_pending');
    assert.equal(f.google.grants.get('900')?.revoked, false);
    assert.equal(await retryPendingRevokes(f.db, { config: f.config, nowMs: nowMs + 1000 }), 1);
    const t = (await readGmailToken(f.db, convId))!;
    assert.deepEqual([t.status, t.sealed, t.email, typeof t.emailHash, typeof t.subHash], ['revoked', null, null, 'string', 'string']);
    assert.equal(f.google.grants.get('900')?.revoked, true);
    assert.equal(await revokeGmail(f.db, convId, { config: f.config, nowMs, reason: 'again' }), 'none');
    // Google already revoked (invalid_token) still ends locally.
    const c2 = await f.customer(), b2 = await f.begin(c2);
    if (b2.start.kind !== 'redirect') throw new Error('unreachable');
    await f.finish(b2.state, b2.start.cookie, f.google.issueCode({ challenge: b2.challenge, sub: '901' }));
    f.google.grants.get('901')!.revoked = true;
    assert.equal(await revokeGmail(f.db, c2, { config: f.config, nowMs, reason: 'customer' }), 'revoked');
  });

  await scenario('two tabs finish together: one claims the link, the other is busy, nothing is revoked', async f => {
    const convId = await f.customer(), one = await f.begin(convId);
    const two = await startConnect(f.db, one.token, { env, nowMs, config: f.config, userAgent: CHROME });
    if (one.start.kind !== 'redirect' || two.kind !== 'redirect') throw new Error('unreachable');
    const state2 = new URL(two.url).searchParams.get('state')!;
    f.google.script('/token', { status: 200, delayMs: 400, body: { access_token: 'at-slow', refresh_token: 'rt-slow', expires_in: 3599,
      scope: 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.send',
      id_token: fakeIdToken({ iss: 'https://accounts.google.com', aud: FAKE_CLIENT_ID, sub: '1100', email: 'two@gmail.com', email_verified: true, exp: 9e9 }) } });
    const [a, b] = await Promise.all([
      f.finish(one.state, one.start.cookie, 'code-a'),
      new Promise(r => setTimeout(r, 120)).then(() => f.finish(state2, two.cookie, 'code-b')),
    ]);
    assert.deepEqual([a.result, b.result], ['connected', 'busy']);
    assert.equal(f.google.requests.filter(r => r.path === '/revoke').length, 0, 'the live grant is never revoked by the loser');
    assert.equal((await f.db.doc(`${OAUTH.links}/${(await f.db.doc(`${OAUTH.heads}/${convId}`).get()).data()!.linkId}`).get()).data()?.completing, null);
  });

  await scenario('replaced account: a failed revoke is queued durably and retried; revoke_pending is replaced safely too', async f => {
    const convId = await f.customer();
    const connect = async (sub: string, at: number) => {
      const b = await f.begin(convId, at);
      if (b.start.kind !== 'redirect') throw new Error('unreachable');
      return f.finish(b.state, b.start.cookie, f.google.issueCode({ challenge: b.challenge, sub }), at + 500);
    };
    assert.equal((await connect('1200', nowMs)).result, 'connected');
    f.google.script('/revoke', { status: 503 });
    assert.equal((await connect('1201', nowMs + 1000)).result, 'connected');
    assert.equal(f.google.grants.get('1200')?.revoked, false);
    assert.equal((await f.db.collection(OAUTH.retired).get()).size, 1, 'old grant queued, not forgotten');
    assert.equal(await retryPendingRevokes(f.db, { config: f.config, nowMs: nowMs + 2000 }), 1);
    assert.equal(f.google.grants.get('1200')?.revoked, true);
    assert.equal((await f.db.collection(OAUTH.retired).get()).size, 0);
    // A disconnect stuck in revoke_pending, then a different account connects: the old grant is still revoked.
    const downKek = { ...f.kek, unwrap: () => Promise.reject(Object.assign(new Error('down'), { code: 'kms_unavailable' })) };
    assert.equal(await revokeGmail(f.db, convId, { config: { ...f.config, kek: downKek }, nowMs: nowMs + 3000, reason: 'customer' }), 'pending');
    assert.equal((await connect('1202', nowMs + 4000)).result, 'connected');
    assert.equal(f.google.grants.get('1201')?.revoked, true);
    assert.equal((await readGmailToken(f.db, convId))?.status, 'connected');
  });

  await scenario('one Google account behind two owners: revoking one keeps the shared grant', async f => {
    const staff = staffOwnerId('SyntheticStaff02')!, convId = await f.customer();
    for (const owner of [staff, convId]) {
      const b = await f.begin(owner);
      if (b.start.kind !== 'redirect') throw new Error('unreachable');
      assert.equal((await f.finish(b.state, b.start.cookie, f.google.issueCode({ challenge: b.challenge, sub: '1300' }))).result, 'connected');
    }
    assert.equal(await revokeGmail(f.db, convId, { config: f.config, nowMs: nowMs + 1000, reason: 'customer' }), 'revoked');
    assert.equal((await readGmailToken(f.db, convId))?.status, 'revoked');
    assert.equal(f.google.grants.get('1300')?.revoked, false, 'staff connection still works');
    assert.equal(await revokeGmail(f.db, staff, { config: f.config, nowMs: nowMs + 2000, reason: 'staff' }), 'revoked');
    assert.equal(f.google.grants.get('1300')?.revoked, true, 'last owner revokes at Google');
  });
  await scenario('twenty retained revoked token rows cannot hide a connected owner of the shared Google grant', async f => {
    const staff = staffOwnerId('LiveOwnerBehindRevokedRows')!, convId = await f.customer();
    for (const owner of [staff, convId]) {
      const b = await f.begin(owner);
      await f.finish(b.state, b.start.cookie, f.google.issueCode({ challenge: b.challenge, sub: '1350' }));
    }
    const token = (await readGmailToken(f.db, convId))!, batch = f.db.batch();
    for (let n = 0; n < 20; n++) batch.set(f.db.doc(`${OAUTH.tokens}/000-revoked-${n}`), {
      ...token, ownerId: `000-revoked-${n}`, status: 'revoked', sealed: null,
    });
    await batch.commit();
    assert.equal(await revokeGmail(f.db, convId, { config: f.config, nowMs, reason: 'customer' }), 'revoked');
    assert.equal(f.google.requests.filter(r => r.path === '/revoke').length, 0);
    assert.equal(f.google.grants.get('1350')?.revoked, false);
    assert.equal((await readGmailToken(f.db, staff))?.status, 'connected');
    await revokeGmail(f.db, staff, { config: f.config, nowMs, reason: 'staff' });
    assert.equal(f.google.grants.get('1350')?.revoked, true, 'the last live owner still revokes');
  });

  await scenario('a revoke racing a same-account reconnect marks the new connection disconnected', async f => {
    const convId = await f.customer(), first = await f.begin(convId);
    if (first.start.kind !== 'redirect') throw new Error('unreachable');
    await f.finish(first.state, first.start.cookie, f.google.issueCode({ challenge: first.challenge, sub: '1400' }));
    const again = await f.begin(convId, nowMs + 1000);
    if (again.start.kind !== 'redirect') throw new Error('unreachable');
    f.google.script('/revoke', { status: 200, delayMs: 500 });
    const revoking = revokeGmail(f.db, convId, { config: f.config, nowMs: nowMs + 1500, reason: 'customer' });
    await new Promise(r => setTimeout(r, 150));
    assert.equal((await f.finish(again.state, again.start.cookie, f.google.issueCode({ challenge: again.challenge, sub: '1400' }), nowMs + 1600)).result, 'connected');
    assert.equal(await revoking, 'revoked');
    const t = (await readGmailToken(f.db, convId))!;
    assert.deepEqual([t.status, t.reason, t.sealed], ['disconnected', 'revoked_during_reconnect', null]);
  });

  await scenario('WhatsApp commands: «اربط الإيميل» → a live link; «افصل الإيميل» → revoked at Google; not allowed without apply consent', async f => {
    const convId = await f.customer();
    const r = await f.say(convId, 'اربط الإيميل');
    if (r.status !== 'ok' || r.replies[0]?.kind !== 'text') throw new Error(`unexpected ${r.status}`);
    const url = r.replies[0].text.split('\n').find(l => l.startsWith('https://sanad.cveeez.net/connect/'))!;
    assert(url, r.replies[0].text);
    const start = await startConnect(f.db, f.tokenOf(url), { env, nowMs, config: f.config, userAgent: CHROME });
    if (start.kind !== 'redirect') throw new Error('link should start');
    const u = new URL(start.url);
    assert.equal((await f.finish(u.searchParams.get('state')!, start.cookie, f.google.issueCode({ challenge: u.searchParams.get('code_challenge')!, sub: '1500' }))).result, 'connected');
    const off = await f.say(convId, 'افصل الإيميل', nowMs + 60_000);
    assert(off.status === 'ok' && off.replies[0]?.kind === 'text' && off.replies[0].text === GMAIL_DISCONNECTED);
    assert.equal((await readGmailToken(f.db, convId))?.status, 'revoked');
    assert.equal(f.google.grants.get('1500')?.revoked, true);
    const again = await f.say(convId, 'افصل الإيميل', nowMs + 70_000);
    assert(again.status === 'ok' && again.replies[0]?.kind === 'text' && again.replies[0].text === GMAIL_NOT_CONNECTED);
    const refused = await f.customer({ applyConsent: { version: 't', decision: 'refused', atMs: 1, inboundId: 'r', reply: '2' } });
    const no = await f.say(refused, 'اربط الإيميل');
    // Refused apply consent: the engine explains the precondition (audit Dec-3) instead of the bare refusal.
    assert(no.status === 'ok' && no.replies[0]?.kind === 'text' && no.replies[0].text.startsWith(GMAIL_BEFORE_APPLY), no.status);
    assert.equal(await readGmailToken(f.db, refused), null);
  });

  await scenario('staff smoke: own connection only, staff inbox only, at most 5 a day', async f => {
    const uid = 'SyntheticStaff03', staff = staffOwnerId(uid)!, smokeEnv = { ...env, SANAD_GMAIL_TEST_INBOXES: 'team-inbox@example.test' };
    assert.deepEqual(await staffSmokeSend(f.db, uid, { config: f.config, env: smokeEnv, nowMs }), { status: 'refused', code: 'gmail_not_connected' });
    const b = await f.begin(staff);
    if (b.start.kind !== 'redirect') throw new Error('unreachable');
    await f.finish(b.state, b.start.cookie, f.google.issueCode({ challenge: b.challenge, sub: '1600' }));
    assert.deepEqual(await staffSmokeSend(f.db, uid, { config: f.config, env, nowMs }), { status: 'refused', code: 'no_test_inbox' });
    for (let i = 0; i < SMOKE_DAILY_LIMIT; i++) assert.equal((await staffSmokeSend(f.db, uid, { config: f.config, env: smokeEnv, nowMs: nowMs + i })).status, 'sent');
    assert.deepEqual(await staffSmokeSend(f.db, uid, { config: f.config, env: smokeEnv, nowMs: nowMs + 9 }), { status: 'refused', code: 'daily_limit' });
    assert.equal(f.google.sentRaw.length, SMOKE_DAILY_LIMIT);
    const mime = Buffer.from(f.google.sentRaw[0], 'base64url').toString('utf8');
    assert(mime.startsWith('To: team-inbox@example.test\r\n'));
    const pdf = Buffer.from(mime.split('Content-Transfer-Encoding: base64\r\n\r\n')[2].split('\r\n--')[0].replace(/\s/g, ''), 'base64').toString('latin1');
    assert(pdf.startsWith('%PDF-1.4') && pdf.trimEnd().endsWith('%%EOF'));
    const view = await gmailAdminView(f.db, uid, { config: f.config, env: smokeEnv, nowMs });
    assert.deepEqual([view.configured, view.testInboxes, view.me?.status, view.smokeToday, view.counts.connected], [true, 1, 'connected', 5, 1]);
  });
  async function lateSmoke(name: string, control: 'kill' | 'disconnect' | 'replace' | 'disabled') {
    await scenario(name, async f => {
      const uid = 'LateSmokeAuthorisation', owner = staffOwnerId(uid)!, b = await f.begin(owner);
      await f.finish(b.state, b.start.cookie, f.google.issueCode({ challenge: b.challenge, sub: '1650' }));
      const smokeEnv = { ...env, SANAD_GMAIL_TEST_INBOXES: 'team-inbox@example.test' };
      let changed = false;
      const db = afterMailAttemptWrite(f.db, async () => {
        const attempts = await f.db.collection(MAIL_ATTEMPTS).where('convId', '==', owner).get();
        if (changed || !attempts.docs.some(d => d.data().state === 'sending')) return;
        changed = true;
        if (control === 'kill') await f.db.doc('sanad_config/runtime').set({ killed: true });
        if (control === 'disabled') smokeEnv.SANAD_ENABLED = 'false';
        if (control === 'disconnect') await f.db.doc(`${OAUTH.tokens}/${owner}`).update({ status: 'disconnected', sealed: null });
        if (control === 'replace') await f.db.doc(`${OAUTH.tokens}/${owner}`).update({ generation: 2, subHash: 'replacement' });
      });
      const result = await staffSmokeSend(db, uid, { config: f.config, env: smokeEnv, nowMs });
      assert(changed); assert.equal(result.status, 'failed');
      assert.equal(f.google.requests.filter(r => r.path === '/gmail/v1/users/me/messages/send').length, 0);
      const attempts = await f.db.collection(MAIL_ATTEMPTS).get();
      assert.equal(attempts.docs[0].data().state, 'aborted');
    });
  }
  await lateSmoke('staff smoke rechecks global kill committed during the Gmail attempt write', 'kill');
  await lateSmoke('staff smoke rechecks disconnected grant committed during the Gmail attempt write', 'disconnect');
  await lateSmoke('staff smoke rejects a replaced preflight grant at the final Gmail boundary', 'replace');
  await lateSmoke('staff smoke rechecks runtime enabled at the final Gmail transport boundary', 'disabled');

  await scenario('staff owner (L5 smoke) + the customer confirmation turn', async f => {
    const staff = staffOwnerId('SyntheticStaff01')!, b = await f.begin(staff);
    if (b.start.kind !== 'redirect') throw new Error('unreachable');
    const r = await f.finish(b.state, b.start.cookie, f.google.issueCode({ challenge: b.challenge, sub: '1000' }));
    assert.equal(r.result, 'connected');
    assert.equal(await afterGmailConnected(f.db, r as { kind: 'staff'; ownerId: string; email: string }, { nowMs, env, runtime }), 'skipped');
    const convId = await f.customer(), c = await f.begin(convId);
    if (c.start.kind !== 'redirect') throw new Error('unreachable');
    const done = await f.finish(c.state, c.start.cookie, f.google.issueCode({ challenge: c.challenge, sub: '1001', email: 'cust@gmail.com' }));
    if (done.result !== 'connected') throw new Error('expected connected');
    assert.equal(await afterGmailConnected(f.db, done, { nowMs: nowMs + 10_000, env, runtime }), 'sent');
    const transcript = await f.db.collection(`sanad_conversations/${convId}/messages`).get();
    const texts = transcript.docs.map(d => String(d.data().text));
    assert(texts.some(t => t.includes('تم ربط Gmail') && t.includes('cust@gmail.com') && t.includes('افصل الإيميل')), texts.join(' | '));
  });
}

main().catch((error) => { console.error(error); console.error('Gmail OAuth emulator suite failed'); process.exitCode = 1; });
