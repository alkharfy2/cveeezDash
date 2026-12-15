import './sanad-test-guard';
import assert from 'node:assert/strict';
import { readGmailConfig, sameOriginForm } from '../sanad/gmail/config';
import { DailyMemory } from './sanad-daily-memory';
import { commitTurn } from '../sanad/funnel/store';
import { gmailCommandReply } from '../sanad/gmail/commands';
import { OAUTH, readConnectedGmail, customerGmailConnected, browserContext, exactScopes, idTokenClaims, normaliseScopes, ownerKindOf, pkceVerifier, SANAD_GMAIL_SCOPES, staffOwnerId, gmailConnectSkipReason } from '../sanad/gmail/oauth';
import { initialFunnelState } from '../sanad/funnel/engine';
import { gmailConnectRequest, gmailDisconnectRequest, isStopRequest } from '../sanad/funnel/grammar';
import { FAKE_CLIENT_ID, fakeIdToken, fakeKek, FULL_SCOPE } from './sanad-gmail-fixtures';

const connected = { status: 'connected', subjectId: 'A' };
assert(customerGmailConnected({ subjectId: 'A' }, connected));
assert(!customerGmailConnected({ subjectId: 'B' }, connected));
assert(!customerGmailConnected({}, connected));
assert(!customerGmailConnected({ subjectId: 'A', gmailDisconnectPending: true }, connected));
assert(customerGmailConnected({ subjectId: 'A' }, { status: 'connected' }));
assert(!customerGmailConnected({ subjectId: 'B', revokedSubjects: ['A'] }, { status: 'connected' }));

assert(!customerGmailConnected({ subjectId: 'B', revokedSubjects: [], purgedAtMs: 30 }, { status: 'connected', connectedAtMs: 20 }));
assert(customerGmailConnected({ subjectId: 'B', revokedSubjects: [], purgedAtMs: 30 }, { status: 'connected', connectedAtMs: 40 }));

// C2 (L1): scope set, embedded browsers, id_token claims, owner ids, config validation.
const nowMs = Date.parse('2026-11-24T12:00:00Z');
for (const stage of ['active', 'onboarding', 'cv_review', 'card', 'awaiting_cv', 'collecting'] as const) {
  const s = { ...initialFunnelState({ nowMs }), stage, paid: { activationId: 'paid', atMs: nowMs, by: 'staff' },
    consent: { version: 'test', atMs: nowMs, inboundId: 'consent', reply: '1' } };
  assert.equal(gmailConnectSkipReason(s), null, stage);
  for (const patch of [{ paid: null }, { consent: null }, { expiredAtMs: nowMs }, { stoppedAtMs: nowMs },
    { erasureRequestedAtMs: nowMs }, { owner: 'human' as const }, { pendingControl: { kind: 'stop' as const, inboundId: 'pending', atMs: nowMs, resumeStage: stage } }]) {
    assert.notEqual(gmailConnectSkipReason({ ...s, ...patch }), null, `${stage}: ${JSON.stringify(patch)}`);
  }
  for (const barrier of ['stopped', 'erased', 'confirming_control', 'paywall', 'new', 'refused'] as const) assert.notEqual(gmailConnectSkipReason({ ...s, stage: barrier }), null, barrier);
}

assert.deepEqual(normaliseScopes(FULL_SCOPE), [...SANAD_GMAIL_SCOPES]);
assert(exactScopes(FULL_SCOPE));
assert(exactScopes('email openid https://www.googleapis.com/auth/gmail.send'));
assert(exactScopes(` openid  ${FULL_SCOPE} `), 'duplicates and whitespace');
assert(!exactScopes('openid https://www.googleapis.com/auth/userinfo.email'), 'gmail.send unchecked on granular consent');
assert(!exactScopes(`${FULL_SCOPE} https://www.googleapis.com/auth/gmail.readonly`), 'extra scope refused');
assert(!exactScopes(`${FULL_SCOPE} profile`));
assert(!exactScopes(undefined) && !exactScopes(''));

const UA = {
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  webviewAndroid: 'Mozilla/5.0 (Linux; Android 14; SM-A546E; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36',
  fbAndroid: 'Mozilla/5.0 (Linux; Android 14; SM-A546E Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/489.0.0.53.79;]',
  safariIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  chromeIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  fbIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/489.0.0.38.107;FBBV/1;FBDV/iPhone15,2]',
  wkIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  instagram: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 357.0.0.25.101',
  whatsapp: 'WhatsApp/2.24.25.80 A',
  desktop: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};
for (const [name, embedded, platform] of [
  ['chromeAndroid', false, 'android'], ['webviewAndroid', true, 'android'], ['fbAndroid', true, 'android'],
  ['safariIos', false, 'ios'], ['chromeIos', false, 'ios'], ['fbIos', true, 'ios'], ['wkIos', true, 'ios'],
  ['instagram', true, 'ios'], ['whatsapp', true, 'other'], ['desktop', false, 'other'],
] as const) assert.deepEqual(browserContext(UA[name]), { embedded, platform }, name);
assert.equal(browserContext(null).embedded, false);

const claims = { iss: 'https://accounts.google.com', aud: FAKE_CLIENT_ID, sub: '100000000000000000001',
  email: 'Staff.One@Gmail.com', email_verified: true, exp: nowMs / 1000 + 600 };
assert.deepEqual(idTokenClaims(fakeIdToken(claims), FAKE_CLIENT_ID, nowMs), { sub: claims.sub, email: 'staff.one@gmail.com' });
assert(idTokenClaims(fakeIdToken({ ...claims, iss: 'accounts.google.com', email_verified: 'true' }), FAKE_CLIENT_ID, nowMs));
assert(idTokenClaims(fakeIdToken({ ...claims, aud: [FAKE_CLIENT_ID, 'other'], azp: FAKE_CLIENT_ID }), FAKE_CLIENT_ID, nowMs));
for (const bad of [
  { iss: 'https://evil.example' }, { aud: 'other.apps.googleusercontent.com' }, { aud: [FAKE_CLIENT_ID], azp: 'other' },
  { exp: nowMs / 1000 - 1 }, { email_verified: false }, { email: 'not-an-email' }, { sub: 'abc' }, { sub: undefined },
]) assert.equal(idTokenClaims(fakeIdToken({ ...claims, ...bad }), FAKE_CLIENT_ID, nowMs), null, JSON.stringify(bad));
assert.equal(idTokenClaims('a.b', FAKE_CLIENT_ID, nowMs), null);
assert.equal(idTokenClaims(undefined, FAKE_CLIENT_ID, nowMs), null);

assert.equal(staffOwnerId('Uid12345678'), 'staff_Uid12345678');
assert.equal(staffOwnerId('bad/uid'), null);
assert.equal(ownerKindOf('staff_Uid12345678'), 'staff');
assert.equal(ownerKindOf('gateway_abcdefghijklmnopqrstuvwxyz012345'), 'customer');
assert.equal(ownerKindOf('sim_abcdefghijklmnopqrstuvwxyz012345'), 'customer');
assert.equal(ownerKindOf('other_abcdefghijk'), null);
assert.equal(ownerKindOf('staff_x'), null);

const linkEnv = { SANAD_FILE_LINK_KEY: Buffer.alloc(32, 5).toString('base64'), SANAD_FILE_LINK_KEY_ID: 'k1' };
const v = pkceVerifier('s'.repeat(43), linkEnv)!;
assert.equal(v.kid, 'k1');
assert.match(v.verifier, /^[A-Za-z0-9_-]{43}$/, 'RFC 7636 verifier length');
assert.notEqual(v.verifier, pkceVerifier('t'.repeat(43), linkEnv)!.verifier);
assert.equal(pkceVerifier('s'.repeat(43), {}), null);
// Key rotation between start and callback: the recorded kid still selects the old key.
const rotated = { SANAD_FILE_LINK_KEY: Buffer.alloc(32, 6).toString('base64'), SANAD_FILE_LINK_KEY_ID: 'k2',
  SANAD_FILE_LINK_KEY_PREV: linkEnv.SANAD_FILE_LINK_KEY, SANAD_FILE_LINK_KEY_PREV_ID: 'k1' };
assert.equal(pkceVerifier('s'.repeat(43), rotated, 'k1')!.verifier, v.verifier);
assert.notEqual(pkceVerifier('s'.repeat(43), rotated)!.verifier, v.verifier);
assert.equal(pkceVerifier('s'.repeat(43), rotated, 'k0'), null);

const kek = fakeKek(), base = { SANAD_GOOGLE_CLIENT_ID: FAKE_CLIENT_ID, SANAD_GOOGLE_CLIENT_SECRET: 'secret-value-123' };
assert.equal(readGmailConfig(base, { kek })?.appVerified, false, 'Gmail app defaults to unverified');
assert.equal(readGmailConfig({ ...base, SANAD_GMAIL_APP_VERIFIED: 'true' }, { kek })?.appVerified, true, 'exact true marks Gmail app verified');
for (const value of ['false', 'TRUE', ' true ', '']) {
  assert.equal(readGmailConfig({ ...base, SANAD_GMAIL_APP_VERIFIED: value }, { kek })?.appVerified, false, 'only exact true marks Gmail app verified');
}
assert.equal(readGmailConfig(base, { kek })?.redirectUri, 'https://sanad.cveeez.net/api/sanad/oauth/callback');
assert.equal(readGmailConfig({ ...base, SANAD_PUBLIC_ORIGIN: 'http://localhost:9002' }, { kek })?.redirectUri, 'http://localhost:9002/api/sanad/oauth/callback');
for (const origin of ['http://sanad.cveeez.net', 'https://sanad.cveeez.net/x', 'https://u:p@sanad.cveeez.net', 'nope']) {
  assert.equal(readGmailConfig({ ...base, SANAD_PUBLIC_ORIGIN: origin }, { kek }), null, origin);
}
assert.equal(readGmailConfig({ ...base, SANAD_GOOGLE_CLIENT_ID: 'x' }, { kek }), null);
assert.equal(readGmailConfig({ ...base, SANAD_GOOGLE_CLIENT_SECRET: '' }, { kek }), null);
assert.equal(readGmailConfig(base), null, 'no KMS configured → no Gmail at all');
// «اربط الإيميل» / «افصل الإيميل»: exact short commands; never STOP; sentences that mention the email are not commands.
for (const t of ['اربط الإيميل', 'اربط الايميل', 'اربط Gmail', 'اربطلي جيميل', 'لينك الربط', 'ربط الإيميل.', 'اربط الإيميل؟']) assert(gmailConnectRequest(t), t);
for (const t of ['افصل الإيميل', 'افصل الايميل', 'فصل جيميل', 'الغي ربط الإيميل', 'شيل الإيميل', 'disconnect Gmail', 'افصل الإيميل!']) {
  assert(gmailDisconnectRequest(t), t); assert(!isStopRequest(t), `${t} must not be STOP`);
}
for (const t of ['الإيميل بتاع الشركة غلط', 'ابعت على الإيميل', 'اربط', 'افصل', 'الغي', 'رقم 2']) {
  assert(!gmailConnectRequest(t) && !gmailDisconnectRequest(t), t);
}
assert(!gmailDisconnectRequest('اربط الإيميل') && !gmailConnectRequest('افصل الإيميل'));

// Start-route CSRF guard. Live bug 2026-11-26: the no-referrer connect page made Chrome send
// `Origin: null` on its own form POST → every real connect ended on «افتح اللينك من نفس المتصفح».
{
  const home = new URL('https://sanad.cveeez.net');
  const h = (o: Record<string, string>) => new Headers({ host: 'sanad.cveeez.net', ...o });
  const ok = (o: Record<string, string>) => sameOriginForm(h(o), home);
  assert(ok({ origin: 'https://sanad.cveeez.net', 'sec-fetch-site': 'same-origin' }));
  assert(ok({ origin: 'null', 'sec-fetch-site': 'same-origin' }), 'no-referrer page: browser-vouched null origin');
  assert(ok({}), 'old browser without Origin or Sec-Fetch-*');
  assert(ok({ origin: 'https://sanad.cveeez.net' }));
  assert(!ok({ origin: 'null' }), 'null origin without Sec-Fetch-Site (sandboxed iframe / old Safari) refused');
  assert(!ok({ origin: 'null', 'sec-fetch-site': 'cross-site' }));
  assert(!ok({ origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' }));
  assert(!ok({ origin: 'https://sanad.cveeez.net', 'sec-fetch-site': 'same-site' }), 'dash.cveeez.net is same-site, not same-origin');
  assert(!ok({ 'sec-fetch-site': 'cross-site' }));
  assert(!sameOriginForm(new Headers({ host: 'dash.cveeez.net', origin: 'https://sanad.cveeez.net' }), home), 'wrong Host');
}
async function withdrawalAndRotation() {
  const store = new DailyMemory(), convId = 'gateway_identitytest';
  const conversation = 'sanad_conversations/' + convId, grant = OAUTH.tokens + '/' + convId;
  const state = initialFunnelState({ nowMs });
  store.seed(conversation, { state, seq: 0, transport: 'gateway', lease: { owner: 'test', untilMs: nowMs + 1 },
    subjectId: 'A', revokedSubjects: [] });
  store.seed(grant, connected);
  assert(await readConnectedGmail(store.db, convId, 'A'));
  await commitTurn(store.db, { convId, owner: 'test', nowMs, state, transcript: [], inboundId: null,
    consents: [], handoff: null, events: [], rotateSubject: true });
  assert.equal(store.snapshot(grant).data()?.status, 'revoke_pending');
  const subjectId = store.snapshot(conversation).data()?.subjectId as string;
  assert.notEqual(subjectId, 'A');
  store.seed(grant, connected);
  assert.equal(await readConnectedGmail(store.db, convId, subjectId), null);
  store.seed(grant, { ...connected, subjectId });
  await store.doc(conversation).update({ gmailDisconnectPending: true });
  assert.equal(await readConnectedGmail(store.db, convId, subjectId), null);
  await gmailCommandReply(store.db, convId, 'disconnect', { nowMs, config: null });
  assert.equal(store.snapshot(conversation).data()?.gmailDisconnectPending, false);
  assert.equal(store.snapshot(grant).data()?.status, 'revoke_pending');
  assert.equal(await readConnectedGmail(store.db, convId, subjectId), null);
}
withdrawalAndRotation().then(() => console.log('✓ sanad-gmail-oauth')).catch(error => { console.error(error); process.exitCode = 1; });
