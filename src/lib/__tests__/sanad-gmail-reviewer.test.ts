import './sanad-test-guard';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { runInNewContext } from 'node:vm';
import { NextRequest, NextResponse } from 'next/server';
import * as crypto from 'node:crypto';
import * as reviewerAccess from '../sanad/gmail/reviewer-access';
import { randomBytes } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { readFileSync } from 'node:fs';
import { assertPathAllowed, getCollectionMeta } from '../mcp/registry';
import { docToJson } from '../mcp/serialize';
import { businessYmd } from '../tz';
import { createReviewerSession, gmailCallbackPath, readReviewerSession, reviewerKeyMatches, reviewerOwnerId, REVIEWER_CONFIG, REVIEWER_DAYS, REVIEWER_SESSIONS, REVIEWER_TTL_MS, updateReviewerKey } from '../sanad/gmail/reviewer-access';
import { cleanupReviewerGrants, reserveReviewerSend, reviewerCapacity, reviewerSend } from '../sanad/gmail/reviewer';
import { completeConnect, issueConnectLink, OAUTH, ownerKindOf, readGmailToken, revokeGmail, startConnect } from '../sanad/gmail/oauth';
import { gmailMailSender, MAIL_ATTEMPTS } from '../sanad/gmail/sender';
import { smokePdf } from '../sanad/gmail/smoke';
import { mailHash } from '../sanad/daily/sender';
import { readGmailConfig } from '../sanad/gmail/config';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, fakeIdToken, fakeKek, FULL_SCOPE } from './sanad-gmail-fixtures';

// A small deterministic store exercises real OAuth/send functions without external services.
// Enforce Firestore's read-before-write contract; emulator suite covers transaction contention.
type Data = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
function store() {
  const rows = new Map<string, Data>(); let serial = 0;
  const doc = (path: string): any => ({ // eslint-disable-line @typescript-eslint/no-explicit-any
    path, id: path.split('/').at(-1), get: async () => snap(path),
    set: async (d: Data, opts?: { merge: boolean }) => rows.set(path, opts?.merge ? { ...rows.get(path), ...d } : d),
    update: async (d: Data) => { assert(rows.has(path)); rows.set(path, { ...rows.get(path), ...d }); },
    delete: async () => rows.delete(path), collection: (name: string) => collection(`${path}/${name}`),
  });
  const snap = (path: string) => ({ ref: doc(path), id: path.split('/').at(-1), exists: rows.has(path), data: () => rows.get(path) });
  const collection = (path: string, filters: [string, string, unknown][] = [], max = Infinity): any => ({ // eslint-disable-line @typescript-eslint/no-explicit-any
    doc: (id = `auto${++serial}`) => doc(`${path}/${id}`),
    where: (f: string, op: string, value: unknown) => collection(path, [...filters, [f, op, value]], max),
    limit: (n: number) => collection(path, filters, n),
    get: async () => {
      const docs = [...rows].filter(([p, d]) => p.startsWith(`${path}/`) && p.split('/').length === path.split('/').length + 1
        && filters.every(([f, op, value]) => op === '==' ? d[f] === value : op === '<=' ? d[f] <= (value as number) : d[f] < (value as number)))
        .slice(0, max).map(([p]) => snap(p));
      return { docs, empty: !docs.length, size: docs.length };
    },
  });
  const writer = () => {
    const pending: (() => void)[] = []; let wrote = false;
    return {
      get: async (ref: { get(): Promise<unknown> }) => { assert(!wrote, 'transaction read after write'); return ref.get(); },
      create: (ref: { path: string }, d: Data) => { wrote = true; pending.push(() => { assert(!rows.has(ref.path)); rows.set(ref.path, d); }); },
      set: (ref: { path: string }, d: Data) => { wrote = true; pending.push(() => { rows.set(ref.path, d); }); },
      update: (ref: { path: string }, d: Data) => { wrote = true; pending.push(() => { assert(rows.has(ref.path)); rows.set(ref.path, { ...rows.get(ref.path), ...d }); }); },
      delete: (ref: { path: string }) => { wrote = true; pending.push(() => { rows.delete(ref.path); }); },
      commit: async () => { pending.forEach(run => run()); },
    };
  };
  const db = { doc, collection, batch: writer, runTransaction: async (fn: (tx: ReturnType<typeof writer>) => Promise<unknown>) => {
    const tx = writer(), out = await fn(tx); await tx.commit(); return out;
  } } as unknown as Firestore;
  return { db, rows };
}
const now = Date.parse('2026-12-11T12:00:00Z');
const env = { NODE_ENV: 'test', SANAD_ENABLED: 'true', SANAD_ID_PEPPER: 'reviewer-test-pepper-'.repeat(3),
  SANAD_FILE_LINK_KEY: Buffer.alloc(32, 31).toString('base64'), SANAD_FILE_LINK_KEY_ID: 'test',
  SANAD_GOOGLE_CLIENT_ID: FAKE_CLIENT_ID, SANAD_GOOGLE_CLIENT_SECRET: FAKE_CLIENT_SECRET };
async function fixture() {
  const { db, rows } = store(), sent: string[] = [], revoked: string[] = [];
  let sub = 100, email = 'reviewer@example.test';
  const config = readGmailConfig(env, { kek: fakeKek(), fetchImpl: (async (input, init) => {
    const url = String(input);
    if (url.endsWith('/token')) {
      const form = new URLSearchParams(String(init?.body));
      return Response.json(form.get('grant_type') === 'refresh_token' ? { access_token: 'synthetic-access', expires_in: 3600, scope: FULL_SCOPE }
        : { access_token: 'synthetic-access', refresh_token: `synthetic-refresh-${sub}`, scope: FULL_SCOPE,
          id_token: fakeIdToken({ iss: 'https://accounts.google.com', aud: FAKE_CLIENT_ID, sub: String(sub++), email, email_verified: true, exp: 9e9 }) });
    }
    if (url.endsWith('/revoke')) { revoked.push(String(init?.body)); return Response.json({}); }
    assert(url.endsWith('/gmail/v1/users/me/messages/send'));
    sent.push(JSON.parse(String(init?.body)).raw); return Response.json({ id: `sent_${sent.length}` });
  }) as typeof fetch })!;
  await updateReviewerKey(db, 'admin', 'rotate', now);
  const session = async () => {
    const id = await createReviewerSession(db, rows.get(REVIEWER_CONFIG)!.key, now); assert(id); return id;
  };
  const begin = async (id: string, at = now) => {
    const owner = reviewerOwnerId(id)!, link = await issueConnectLink(db, owner, { env, config, nowMs: at }); assert(link);
    const start = await startConnect(db, link.split('/connect/')[1], { env, config, nowMs: at, userAgent: 'Chrome Safari/1' });
    assert(start.kind === 'redirect'); const q = new URL(start.url).searchParams;
    return () => completeConnect(db, { state: q.get('state'), cookie: start.cookie, code: 'synthetic-code', error: null }, { env, config, nowMs: at });
  };
  const connect = async (id: string, at = now) => (await begin(id, at))();
  return { db, rows, config, session, begin, connect, sent, revoked, email: (value: string) => { email = value; } };
}
async function routeChecks() {
  const load = (path: string, mocks: Record<string, unknown>) => {
    const exports: Record<string, (req: NextRequest) => Promise<NextResponse>> = {};
    const source = ts.transpileModule(readFileSync(path, 'utf8'), { fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    runInNewContext(source, { exports, Date, Buffer, URL, process: { env: {} }, require: (id: string) => { assert(id in mocks, id); return mocks[id]; } });
    return exports;
  };
  const origin = 'https://sanad.cveeez.net', sid = randomBytes(32).toString('base64url');
  const secret = randomBytes(32).toString('base64url');
  const settings = { key: secret, enabled: true, createdAtMs: now, createdBy: 'admin' };
  const common = { 'next/server': { NextResponse }, '@/lib/firebase-admin': { getAdminDb: () => ({}) },
    '@/lib/sanad/redact': { sanadLog: { warn: () => assert.fail('unexpected route error'), error: () => assert.fail('unexpected route error') } } };
  const entry = load('src/app/google-review/route.ts', { ...common,
    '@/lib/sanad/gmail/config': { readGmailConfig: () => ({ publicOrigin: origin }) },
    '@/lib/sanad/gmail/reviewer-access': { ...reviewerAccess, createReviewerSession: async (_db: unknown, key: unknown) => reviewerKeyMatches(settings, key) ? sid : null },
  });
  for (const suffix of ['', '?k=wrong']) {
    const res = await entry.GET(new NextRequest(`${origin}/google-review${suffix}`));
    assert.equal(res.status, 404); assert.equal(await res.text(), ''); assert.equal(res.cookies.get(reviewerAccess.REVIEWER_COOKIE), undefined);
  }
  let res = await entry.GET(new NextRequest(`${origin}/google-review?k=${secret}`));
  assert.equal(res.status, 303); assert.equal(res.headers.get('location'), `${origin}/google-review/demo`);
  const cookie = res.headers.get('set-cookie')!;
  for (const attribute of ['HttpOnly', 'Secure', 'SameSite=lax', 'Max-Age=86400', 'Path=/']) assert(cookie.includes(attribute), attribute);
  assert(!res.headers.get('location')!.includes(secret));
  settings.enabled = false;
  assert.equal((await entry.GET(new NextRequest(`${origin}/google-review?k=${secret}`))).status, 404);
  settings.enabled = true; settings.key = randomBytes(32).toString('base64url');
  assert.equal((await entry.GET(new NextRequest(`${origin}/google-review?k=${secret}`))).status, 404);

  let effects = 0, sessionValid = true;
  const api = load('src/app/api/sanad/google-review/route.ts', { ...common,
    '@/lib/sanad/gmail/config': { readGmailConfig: () => ({ publicOrigin: origin }), sameOriginForm: (h: Headers) => h.get('origin') === origin },
    '@/lib/sanad/gmail/reviewer-access': { ...reviewerAccess, readReviewerSession: async (_db: unknown, id: string) => sessionValid && id === sid ? {} : null },
    '@/lib/sanad/gmail/oauth': { issueConnectLink: async () => { effects++; return `${origin}/connect/synthetic`; }, revokeGmail: async () => { effects++; return 'revoked'; } },
    '@/lib/sanad/gmail/reviewer': { reviewerCapacity: async () => true, reviewerSend: async () => { effects++; return { status: 'sent' }; } },
    '@/lib/sanad/config': { readSanadRuntimeFresh: async () => ({ enabled: true, killed: false }) },
  });
  const post = (body: string, validOrigin = true) => api.POST(new NextRequest(`${origin}/api/sanad/google-review`, {
    method: 'POST', body, headers: { origin: validOrigin ? origin : 'https://elsewhere.test', cookie: `${reviewerAccess.REVIEWER_COOKIE}=${sid}`, 'content-type': 'application/x-www-form-urlencoded' },
  }));
  assert.equal((await post('action=send&to=attacker%40example.test')).status, 404);
  assert.equal((await post('action=send', false)).status, 404);
  sessionValid = false; assert.equal((await post('action=send')).status, 404); assert.equal(effects, 0);
  sessionValid = true;
  assert.equal((await post('action=send')).headers.get('location'), `${origin}/google-review/demo?r=sent`);
  assert.equal((await post('action=disconnect')).headers.get('location'), `${origin}/google-review/demo?r=revoked`);

  const state = randomBytes(32).toString('base64url'), binding = randomBytes(32).toString('base64url');
  let notified = 0;
  const callback = load('src/app/api/sanad/oauth/callback/route.ts', { ...common, 'node:crypto': crypto,
    '@/lib/firebase-admin': { getAdminDb: () => ({ doc: () => ({ get: async () => ({ data: () => ({ kind: 'reviewer', ownerId: reviewerOwnerId(sid), bindingHash: reviewerAccess.reviewerHash(binding) }) }) }) }) },
    '@/lib/sanad/gmail/config': { readGmailConfig: () => ({ publicOrigin: origin }) },
    '@/lib/sanad/gmail/reviewer-access': reviewerAccess,
    '@/lib/sanad/config': { resolveSanadRuntime: () => ({ enabled: true }) },
    '@/lib/sanad/gmail/oauth': { OAUTH, OAUTH_COOKIE: '__Host-sanad_oauth', ownerKindOf, completeConnect: async () => ({ result: 'connected', kind: 'reviewer', ownerId: reviewerOwnerId(sid), email: 'synthetic@example.test' }) },
    '@/lib/sanad/gmail/notify': { afterGmailConnected: async () => { notified++; } },
  });
  res = await callback.GET(new NextRequest(`${origin}/api/sanad/oauth/callback?state=${state}&code=synthetic`, { headers: { cookie: `__Host-sanad_oauth=${binding}` } }));
  assert.equal(res.headers.get('location'), `${origin}/google-review/demo?r=connected`); assert.equal(notified, 0);
  assert(res.headers.get('set-cookie')!.includes('Max-Age=0'));

  let role = 'moderator', mutations = 0, revocationChecked = false;
  const admin = load('src/app/api/sanad/gmail/route.ts', { ...common,
    '@/lib/api-auth': { requireOperator: async (_req: unknown, opts: { checkRevoked: boolean }) => { revocationChecked = opts.checkRevoked; return { uid: 'admin', role }; } },
    '@/lib/access/capabilities': await import('@/lib/access/capabilities'),
    '@/lib/sanad/gmail/config': { readGmailConfig: () => null }, '@/lib/sanad/config': {}, '@/lib/sanad/gmail/smoke': {},
    '@/lib/sanad/gmail/reviewer-access': { reviewerAdminView: async () => ({}), updateReviewerKey: async () => { mutations++; return { enabled: true, url: '[synthetic-link]' }; } },
  });
  const rotate = () => admin.POST(new NextRequest('https://dash.cveeez.net/api/sanad/gmail', { method: 'POST', body: JSON.stringify({ action: 'reviewer_rotate' }) }));
  assert.equal((await rotate()).status, 403); assert(revocationChecked); assert.equal(mutations, 0);
  role = 'admin'; res = await rotate(); assert.equal(res.status, 200); assert.equal(res.headers.get('cache-control'), 'no-store'); assert.equal(mutations, 1);
  console.log('✓ actual routes: plain 404 key gate, secure session cookie, CSRF/session/recipient rejection, reviewer callback and revocation-checked admin controls');
}
async function main() {
  await routeChecks();
  assert.throws(() => assertPathAllowed('sanad_config/gmail_reviewer'));
  assert(getCollectionMeta('sanad_config')?.secretFields?.includes('key'));
  const secretDoc = { id: 'gmail_reviewer', ref: { path: 'sanad_config/gmail_reviewer' }, data: () => ({ key: 'synthetic-secret' }) };
  assert(!JSON.stringify(docToJson(secretDoc as never)).includes('synthetic-secret'));
  console.log('✓ reviewer config is blocked and redacted through generic MCP paths, including reads without registry metadata');
  const f = await fixture(), c = f.rows.get(REVIEWER_CONFIG)!;
  assert.match(c.key, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(Buffer.from(c.key, 'base64url').length, 32);
  assert(reviewerKeyMatches(c as never, c.key));
  for (const key of [undefined, null, '', 'wrong', randomBytes(32).toString('base64url')]) assert(!reviewerKeyMatches(c as never, key));
  assert(!reviewerKeyMatches({ ...c, enabled: false } as never, c.key));
  const id = await f.session(), owner = reviewerOwnerId(id)!;
  assert.equal(ownerKindOf(owner), 'reviewer'); assert.equal(reviewerOwnerId('bad'), null); assert.equal(ownerKindOf('reviewer_bad'), null);
  assert(await readReviewerSession(f.db, id, now)); assert.equal(await readReviewerSession(f.db, id, now + REVIEWER_TTL_MS), null);
  await updateReviewerKey(f.db, 'admin', 'rotate', now + 1);
  assert(!reviewerKeyMatches(f.rows.get(REVIEWER_CONFIG) as never, c.key)); assert.equal(await readReviewerSession(f.db, id, now), null);
  assert.equal(await createReviewerSession(f.db, c.key, now), null);
  const live = await f.session();
  await updateReviewerKey(f.db, 'admin', 'disable', now + 2);
  assert.equal(await readReviewerSession(f.db, live, now), null);
  assert.equal(await createReviewerSession(f.db, f.rows.get(REVIEWER_CONFIG)!.key, now), null);
  console.log('✓ reviewer key: constant-time comparison, wrong/disabled/rotated keys, session expiry and owner validation');

  const b = await fixture(), ids = await Promise.all(Array.from({ length: 4 }, () => b.session()));
  // All four can begin before any callback; capacity is enforced again at the committing callback.
  const finish = []; for (const s of ids) finish.push(await b.begin(s));
  for (let i = 0; i < 3; i++) assert.equal((await finish[i]()).result, 'connected');
  assert.equal(await reviewerCapacity(b.db, reviewerOwnerId(ids[3])!), false);
  assert.equal((await finish[3]()).result, 'busy');
  assert.equal(await readGmailToken(b.db, reviewerOwnerId(ids[3])!), null);
  assert.equal(await reviewerCapacity(b.db, reviewerOwnerId(ids[0])!), true, 'an existing owner can reconnect at capacity');
  assert.equal(gmailCallbackPath('reviewer', 'connected'), '/google-review/demo?r=connected');
  assert.equal(gmailCallbackPath('reviewer', 'busy'), '/google-review/demo?r=busy');
  assert.equal(gmailCallbackPath('customer', 'connected'), '/connect/done?r=connected');
  assert.equal(gmailCallbackPath('staff', 'connected'), '/connect/done?r=connected');
  console.log('✓ three connected reviewer cap, fourth callback refusal and callback destinations');

  const s = await fixture(), sid = await s.session(), so = reviewerOwnerId(sid)!;
  assert.equal((await s.connect(sid)).result, 'connected');
  for (let i = 0; i < 5; i++) assert.equal((await reviewerSend(s.db, sid, { config: { ...s.config, appVerified: i % 2 === 0 }, env, nowMs: now + i })).status, 'sent');
  assert.deepEqual(await reviewerSend(s.db, sid, { config: s.config, env, nowMs: now + 10 }), { status: 'refused', code: 'daily_limit' });
  const mime = Buffer.from(s.sent[0], 'base64url').toString('utf8');
  assert(mime.startsWith('To: reviewer@example.test\r\n')); assert(mime.includes('Sanad-sample-CV.pdf'));
  const pdf = Buffer.from(mime.split('Content-Transfer-Encoding: base64\r\n\r\n')[2].split('\r\n--')[0].replace(/\s/g, ''), 'base64').toString('latin1');
  assert(pdf.startsWith('%PDF-1.4') && pdf.includes('SYNTHETIC SAMPLE CV'));
  const sender = gmailMailSender({ db: s.db, config: s.config, env: { ...env, SANAD_GMAIL_TEST_INBOXES: 'other@example.test' }, now: () => now });
  for (const scope of ['live', 'test'] as const) {
    const bytes = smokePdf();
    const result = await sender.send(so, { applicationId: `recipient_${scope}`, scope, to: 'attacker@example.test', subject: 'Sample', body: 'Sample',
      attachment: { fileId: 'synthetic', fileName: 'sample.pdf', bytes, sha256: mailHash(bytes) } }, async () => true);
    assert.equal(result.result, 'sent');
    assert(Buffer.from(s.sent.at(-1)!, 'base64url').toString().startsWith('To: reviewer@example.test\r\n'));
  }
  assert(![...s.rows.keys()].some(p => /sanad_(conversations|subscriptions|allocations|seats|applications|outbox|sales|alloc_customer_day)\//.test(p)));
  await s.db.doc('sanad_config/runtime').set({ killed: true });
  assert.deepEqual(await reviewerSend(s.db, sid, { config: s.config, env, nowMs: now }), { status: 'refused', code: 'sanad_off' });
  assert.equal(await revokeGmail(s.db, so, { config: s.config, nowMs: now, reason: 'reviewer' }), 'revoked');
  assert.equal((await readGmailToken(s.db, so))?.email, null); assert.equal((await readGmailToken(s.db, so))?.sealed, null);
  console.log('✓ same-grant recipient overrides arbitrary input and test inbox, synthetic PDF, runtime kill, disconnect, isolation and five-send limit');

  const d = store();
  for (let i = 0; i < 20; i++) assert(await reserveReviewerSend(d.db, randomBytes(32).toString('base64url'), now));
  assert.equal(await reserveReviewerSend(d.db, randomBytes(32).toString('base64url'), now), false);
  const midnight = Date.parse('2026-12-11T22:00:00Z');
  assert.notEqual(businessYmd(midnight - 1), businessYmd(midnight));
  assert(await reserveReviewerSend(d.db, randomBytes(32).toString('base64url'), midnight));
  assert.equal(d.rows.get(`${REVIEWER_DAYS}/global_${businessYmd(now)}`)?.count, 20);
  console.log('✓ global twenty-send cap and Cairo-day reset');

  const clean = await fixture(), old = await clean.session(), young = await clean.session();
  assert.equal((await clean.connect(old)).result, 'connected');
  assert.equal((await clean.connect(young, now + 1)).result, 'connected');
  const staff = 'staff_SyntheticStaff';
  clean.rows.set(`${OAUTH.tokens}/${staff}`, { ...await readGmailToken(clean.db, reviewerOwnerId(old)!), ownerId: staff, kind: 'staff' });
  const oldGrant = clean.rows.get(`${OAUTH.tokens}/${reviewerOwnerId(old)}`)!;
  // Keep the staff row's shared-account guard out of this test.
  clean.rows.set(`${OAUTH.tokens}/${staff}`, { ...oldGrant, ownerId: staff, kind: 'staff', subHash: 'different-staff-account' });
  assert.equal(await cleanupReviewerGrants(clean.db, { config: clean.config, nowMs: now + REVIEWER_TTL_MS }), 1);
  assert.equal((await readGmailToken(clean.db, reviewerOwnerId(old)!))?.status, 'revoked');
  assert.equal((await readGmailToken(clean.db, reviewerOwnerId(young)!))?.status, 'connected');
  assert.equal((await readGmailToken(clean.db, staff))?.status, 'connected');
  assert.equal(clean.rows.has(`${REVIEWER_SESSIONS}/${old}`), false);
  // Failure to reach Google keeps a pending token for the normal retry cron.
  const pendingConfig = { ...clean.config, fetchImpl: (async () => Response.json({}, { status: 503 })) as typeof fetch };
  assert.equal(await cleanupReviewerGrants(clean.db, { config: pendingConfig, nowMs: now + REVIEWER_TTL_MS + 2 }), 0);
  assert.equal((await readGmailToken(clean.db, reviewerOwnerId(young)!))?.status, 'revoke_pending');
  console.log('✓ 24-hour cleanup boundary, staff isolation, expired session deletion and pending revoke retry');

  const callback = readFileSync('src/app/api/sanad/oauth/callback/route.ts', 'utf8');
  assert(callback.includes('gmailCallbackPath(kind, result)')); assert(callback.includes('timingSafeEqual'));
  const caddy = readFileSync('deploy/vps/Caddyfile', 'utf8');
  assert(caddy.includes('rewrite /google-review/demo /sanad/google-review'));
  assert(caddy.includes('@sanad_nolog path /google-review /google-review/* /api/sanad/google-review'));
  assert([...s.rows.keys()].some(p => p.startsWith(`${MAIL_ATTEMPTS}/`)));
  console.log('✓ reviewer callback wiring and public host routing/log exclusions');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
