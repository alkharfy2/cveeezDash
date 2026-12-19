import './sanad-test-guard';
import { seedPayment } from './sanad-payment-fixture';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type Firestore, type DocumentData } from 'firebase-admin/firestore';
import { dispatchSanadOutbox, type DispatchDeps } from '../sanad/gateway/dispatch';
import { activateSanad, type ActivationRequest, type SaleInput } from '../sanad/plans/activate';
import { DEFAULT_SANAD_PLANS } from '../sanad/plans/config';
import { conversationIdFor } from '../sanad/funnel/ids';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { runSendQueue } from '../sanad/daily/send';
import { mailHash, type SanadMailMessage } from '../sanad/daily/sender';
import { businessYmd } from '../tz';
import { gmailMailSender } from '../sanad/gmail/sender';
import { readGmailConfig } from '../sanad/gmail/config';
import { OAUTH, SANAD_GMAIL_SCOPES, type GmailToken } from '../sanad/gmail/oauth';
import { sealSecret, tokenAad } from '../sanad/gmail/token-crypto';
import { dailyFixture } from './sanad-daily-fixtures';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, fakeKek, startFakeGoogle } from './sanad-gmail-fixtures';

const phone = '201000000001', lid = '987654321012345', nowMs = 1_800_000_000_000;
const live = { enabled: true, killed: false, dryRun: false };
const baseEnv = { NODE_ENV: 'production', SANAD_ID_PEPPER: 'dogfood-test-only-pepper-'.repeat(3),
  SANAD_GATEWAY_SESSIONS: 'dogfood-session', SANAD_DOGFOOD_IDS: `${phone},${lid}` };
async function scenario(name: string, run: (db: Firestore) => Promise<void>) {
  const projectId = `demo-dogfood-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId), db = getFirestore(app);
  try { await run(db); console.log(`✓ ${name}`); }
  finally { await db.terminate(); await deleteApp(app); }
}
async function dispatcher(db: Firestore) {
  const env: Record<string, string | undefined> = { ...baseEnv }, mirrored: string[] = [], sent: string[] = [];
  let serial = 0, runtime = { ...live }, beforeGuard: (() => Promise<void>) | null = null;
  const deps: DispatchDeps = { db, env, now: () => nowMs, sleep: async () => {}, runtimeFresh: async () => ({ ...runtime }),
    claimSlot: async () => ({ allowed: true, reason: 'ok' }), recordSuccess: async () => {}, recordFailure: async () => {},
    send: async (_s, _address, text, beforeSend) => {
      if (beforeGuard) await beforeGuard();
      if (!await beforeSend()) return { aborted: true };
      sent.push(text); return `synthetic-${sent.length}`;
    }, mirror: async ({ entry }) => { mirrored.push(entry.id); },
    // Staff gating only; the ledger's kit gate is covered with real kits in sanad-emu-alloc.
    kitGate: async () => null };
  await db.doc(`gateway_sessions/${env.SANAD_GATEWAY_SESSIONS}`).set({ status: 'WORKING' });
  await db.doc(`sanad_gateway_sessions/${env.SANAD_GATEWAY_SESSIONS}`).set({ mode: 'transfer_only' });
  await db.doc('sanad_config/daily').set({ enabled: true });
  async function seed(staff: boolean, daily: 'digest' | 'summary' | 'kit' | null = null, identity: DocumentData = {}) {
    const id = `synthetic_${++serial}`, gateway = db.doc(`gateway_conversations/${id}`), conv = db.doc(`sanad_conversations/${id}`);
    const entry = db.doc(`sanad_outbox/${id}`), list = daily ? db.doc(`${daily === 'digest' ? 'sanad_digests' : 'sanad_summaries'}/${id}`) : null;
    await gateway.set({ clientPhone: staff ? phone : '201999999999', ...identity, sanad: { owner: 'sanad', seq: 1 } });
    await conv.set({ subjectId: id, state: { owner: 'sanad', paid: { activationId: 'synthetic' }, consent: { version: 'synthetic' }, stage: 'active' } });
    if (list) await list.set({ convId: id, status: 'built', ymd: businessYmd(nowMs) });
    if (daily === 'kit' && staff) {
      const applicationId = `kit_${id}`;
      await list!.update({ subjectId: id, kits: [{ applicationId, allocId: id, contentHash: 'synthetic-hash' }] });
      await db.doc(`sanad_allocations/${id}`).set({ convId: id, applicationId, channel: 'kit', state: 'reserved', deliverDeadlineMs: nowMs + 60_000,
        sourcePostingId: `posting_${id}` });
      await db.doc(`sanad_tailored/${applicationId}`).set({ convId: id, subjectId: id, applicationId, status: 'ready',
        contentHash: 'synthetic-hash', approval: { contentHash: 'synthetic-hash' }, masterHash: 'synthetic-master' });
      // Stage 3: a kit goes only while its master CV is still the approved one and its job is still open.
      await db.doc(`sanad_cv_masters/${id}`).set({ convId: id, subjectId: id, status: 'approved',
        current: { hash: 'synthetic-master' }, approval: { hash: 'synthetic-master' } });
      await db.doc(`sanad_postings/posting_${id}`).set({ eligible: true, closedAtMs: null });
    }
    await entry.set({ convId: id, gatewayConversationId: id, session: env.SANAD_GATEWAY_SESSIONS, ownerSeq: 1,
      kind: daily ? 'proactive' : 'reply', text: id, createdAtMs: nowMs - 1000, triggerAtMs: nowMs - 1000,
      turnKey: id, index: 0, status: 'queued', notBeforeMs: 0, attempts: 0, lease: null,
      ...(daily === 'digest' ? { digestId: id } : daily ? { summaryId: id } : {}),
      ...(daily === 'kit' ? { kitApplicationId: staff ? `kit_${id}` : 'synthetic-kit' } : {}) });
    return { id, gateway, conv, entry, data: async () => (await entry.get()).data()!,
      run: () => dispatchSanadOutbox(deps, { gatewayConversationId: id }) };
  }
  return { deps, env, sent, mirrored, seed, setRuntime: (r: typeof runtime) => { runtime = r; },
    beforeGuard: (f: () => Promise<void>) => { beforeGuard = f; } };
}

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped dogfood: FIRESTORE_EMULATOR_HOST not set'); return; }
  await scenario('L6 dogfood refuses non-staff dispatch, sends staff, and keeps production daily dry outside dogfood', async db => {
    const f = await dispatcher(db);
    for (const kind of [null, 'digest', 'summary', 'kit'] as const) {
      const item = await f.seed(false, kind), before = f.sent.length;
      assert.equal((await item.run()).cancelled, 1);
      assert.equal((await item.data()).status, 'cancelled'); assert.equal((await item.data()).reason, 'dogfood_not_staff');
      assert.equal(f.sent.length, before); assert(!f.mirrored.includes(item.id));
      await item.run(); assert.equal(f.sent.length, before); // Terminal: no retry.
    }
    for (const identity of [{}, { clientPhone: null, clientLid: `${lid}@lid` }]) {
      const staff = await f.seed(true, null, identity);
      assert.equal((await staff.run()).sent, 1); assert(f.mirrored.includes(staff.id));
    }
    for (const kind of ['digest', 'summary', 'kit'] as const) assert.equal((await (await f.seed(true, kind)).run()).sent, 1);
    f.setRuntime({ ...live, dryRun: true });
    assert.equal((await (await f.seed(true, 'digest')).run()).dryRun, 1);
    f.setRuntime(live);
    f.env.SANAD_DOGFOOD_IDS = '';
    for (const kind of ['digest', 'summary', 'kit'] as const) assert.equal((await (await f.seed(true, kind)).run()).dryRun, 1);
    assert.equal((await (await f.seed(false)).run()).sent, 1); // Empty allowlist preserves live replies.
  });
  await scenario('dogfood is rechecked at transport and STOP, customer kill and runtime kill still win', async db => {
    const f = await dispatcher(db), changed = await f.seed(true);
    f.beforeGuard(async () => { await changed.gateway.update({ clientPhone: '201999999999' }); });
    await changed.run(); assert.equal((await changed.data()).reason, 'dogfood_not_staff');
    assert.equal(f.sent.length, 0); assert.equal(f.mirrored.length, 0);
    const stopped = await f.seed(false);
    await stopped.gateway.update({ 'sanad.stopInboundAtMs': nowMs });
    await stopped.run(); assert.equal((await stopped.data()).reason, 'stopped');
    const killed = await f.seed(false);
    await db.doc(`sanad_customer_kills/${killed.id}`).set({ killed: true });
    await killed.run(); assert.equal((await killed.data()).reason, 'customer_killed');
    const globalKill = await f.seed(false);
    f.setRuntime({ ...live, enabled: false, killed: true });
    await globalKill.run(); assert.equal((await globalKill.data()).reason, 'runtime_off');
    assert.equal((await globalKill.data()).status, 'queued');
    assert.equal(f.sent.length, 0); assert.equal(f.mirrored.length, 0);
  });
  for (const test of [
    { name: 'switch OFF + active live subscription', on: false, subscription: { status: 'active', test: false, endsAtMs: nowMs + 60_000 }, status: 'dry_run' },
    { name: 'switch ON + active live subscription', subscription: { status: 'active', test: false, endsAtMs: nowMs + 60_000 }, status: 'sent' },
    { name: 'switch ON + test subscription', subscription: { status: 'active', test: true, endsAtMs: nowMs + 60_000 }, status: 'dry_run' },
    { name: 'switch ON + expired live subscription', subscription: { status: 'active', test: false, endsAtMs: nowMs }, status: 'dry_run' },
    { name: 'switch ON + missing subscription', status: 'dry_run' },
    { name: 'switch ON + active live subscription + non-staff in dogfood', dogfood: true,
      subscription: { status: 'active', test: false, endsAtMs: nowMs + 60_000 }, status: 'cancelled' },
    { name: 'switch ON + active live subscription + runtime dry', dryRun: true,
      subscription: { status: 'active', test: false, endsAtMs: nowMs + 60_000 }, status: 'dry_run' },
    { name: 'switch ON + inactive subscription', subscription: { status: 'ended', test: false, endsAtMs: nowMs + 60_000 }, status: 'dry_run' },
    { name: 'switch ON + nonnumeric expiry', subscription: { status: 'active', test: false, endsAtMs: String(nowMs + 60_000) }, status: 'dry_run' },
  ]) {
    await scenario(`live daily delivery: ${test.name}`, async db => {
      const f = await dispatcher(db);
      f.env.SANAD_DOGFOOD_IDS = test.dogfood ? phone : '';
      f.env.SANAD_LIVE_DELIVERY = test.on === false ? undefined : 'true';
      f.setRuntime({ ...live, dryRun: test.dryRun === true });
      const item = await f.seed(false, 'digest');
      if (test.subscription) await db.doc(`sanad_subscriptions/${item.id}`).set(test.subscription);
      const result = await item.run(), data = await item.data();
      assert.equal(data.status, test.status);
      assert.equal(result.sent, test.status === 'sent' ? 1 : 0);
      assert.equal(result.dryRun, test.status === 'dry_run' ? 1 : 0);
      assert.equal(f.sent.length, test.status === 'sent' ? 1 : 0);
      if (test.dogfood) {
        assert.equal(result.cancelled, 1);
        assert.equal(data.reason, 'dogfood_not_staff');
      }
    });
  }
  for (const change of ['expired', 'test', 'inactive', 'deleted', 'switch_off'] as const) {
    await scenario(`live delivery eligibility is rechecked before transport: ${change}`, async db => {
      const f = await dispatcher(db);
      f.env.SANAD_DOGFOOD_IDS = '';
      f.env.SANAD_LIVE_DELIVERY = 'true';
      const item = await f.seed(false, 'digest'), sub = db.doc(`sanad_subscriptions/${item.id}`);
      await sub.set({ status: 'active', test: false, endsAtMs: nowMs + 60_000 });
      f.beforeGuard(async () => {
        if (change === 'expired') await sub.update({ endsAtMs: nowMs });
        if (change === 'test') await sub.update({ test: true });
        if (change === 'inactive') await sub.update({ status: 'ended' });
        if (change === 'deleted') await sub.delete();
        if (change === 'switch_off') f.env.SANAD_LIVE_DELIVERY = '';
      });
      assert.equal((await item.run()).sent, 0);
      assert.equal(f.sent.length, 0);
      assert.equal((await item.data()).status, 'queued');
      assert.equal((await item.data()).reason, 'runtime_dry');
    });
  }
  for (const test of [
    { name: 'listed tester after go-live', on: true, listed: true, dogfood: false, status: 'sent' },
    { name: 'listed tester with live OFF', on: false, listed: true, dogfood: false, status: 'dry_run' },
    { name: 'unlisted test subscription after go-live', on: true, listed: false, dogfood: false, status: 'dry_run' },
    { name: 'tester-only number cannot pass dogfood lock', on: true, listed: true, dogfood: true, status: 'cancelled' },
  ]) {
    await scenario(`staff tester delivery: ${test.name}`, async db => {
      const f = await dispatcher(db);
      f.env.SANAD_DOGFOOD_IDS = test.dogfood ? phone : '';
      f.env.SANAD_STAFF_TESTER_IDS = '201999999999';
      f.env.SANAD_LIVE_DELIVERY = test.on ? 'true' : 'false';
      const item = await f.seed(false, 'digest', test.listed ? {} : { clientPhone: '201888888888' });
      const sub = db.doc(`sanad_subscriptions/${item.id}`);
      await sub.set({ status: 'active', test: true, endsAtMs: nowMs + 60_000 });
      const result = await item.run(), data = await item.data();
      assert.equal(data.status, test.status);
      assert.equal(result.sent, test.status === 'sent' ? 1 : 0);
      assert.equal(result.dryRun, test.status === 'dry_run' ? 1 : 0);
      assert.equal(f.sent.length, test.status === 'sent' ? 1 : 0);
      if (test.dogfood) assert.equal(data.reason, 'dogfood_not_staff');
      assert.equal((await sub.get()).data()!.test, true);
    });
  }
  await scenario('dogfood activation is forced test with no sale, seat or guarantee; empty env preserves live activation', async db => {
    const env = { ...baseEnv }, blobStore = memoryBlobStore(); let sales = 0;
    await db.doc('sanad_config/plans').set(DEFAULT_SANAD_PLANS);
    const deps = { db, env, runtime: live, blobStore, recordSale: async (s: SaleInput) => {
      sales++;
      await db.doc(`sales/${s.saleId}`).set({ sanad: { activationId: s.activationId, planId: s.plan.id },
        packageId: s.plan.id, finalAmount: s.priceEgp, paymentStatus: 'paid', currency: 'EGP',
        conversationId: s.gatewayConversationId });
      return { saleId: s.saleId };
    } };
    async function activate(id: string, test: boolean) {
      const gateway = { conversationId: id, session: env.SANAD_GATEWAY_SESSIONS, chatKey: id, numberKey: `gw:${phone}` };
      await db.doc(`gateway_conversations/${id}`).set({ channelNumberId: gateway.session, clientPhone: phone, sanad: { owner: 'human', seq: 1 } });
      const req: ActivationRequest = { transport: 'gateway', convId: conversationIdFor('gateway', id, env), gateway,
        paymentId: env.SANAD_DOGFOOD_IDS ? null : await seedPayment(db, nowMs, 990),
        activationKey: randomUUID(), planId: 'sanad_eng_30d', paymentMethod: 'other', by: { uid: 'staff', name: null }, test, nowMs, isAdmin: true };
      const result = await activateSanad(deps, req); assert.equal(result.status, 'done', JSON.stringify(result));
      const sub = (await db.doc(`sanad_subscriptions/${req.convId}`).get()).data()!;
      const a = (await db.collection('sanad_activations').where('convId', '==', req.convId).get()).docs[0].data();
      return { sub, a };
    }
    const dogfood = await activate('synthetic-staff', false);
    assert.equal(dogfood.a.test, true); assert.equal(dogfood.a.seatTaken, false); assert.equal(dogfood.a.saleId, null);
    assert.equal(dogfood.sub.test, true); assert.equal(dogfood.sub.seatHeld, false); assert.equal(dogfood.sub.periods[0].guarantee, null);
    assert.equal(sales, 0); assert.equal((await db.doc('sanad_seats/engineering').get()).exists, false);
    env.SANAD_DOGFOOD_IDS = '';
    const normal = await activate('synthetic-live', false);
    assert.equal(normal.a.test, false); assert.equal(normal.a.seatTaken, true); assert.equal(normal.sub.test, false);
    assert(normal.sub.periods[0].guarantee); assert.equal(sales, 1);
    assert.equal((await db.doc('sanad_seats/engineering').get()).data()!.held, 1);
  });
  await scenario('dogfood mail queue holds live allocations before preparation and empty env sends through the fake', async db => {
    const f = await dailyFixture(db), x = await f.offer(), env = { ...f.deps.env, SANAD_DOGFOOD_IDS: phone };
    assert.equal(x.a.scope, 'live');
    const run = () => runSendQueue({ ...f.deps, env }, { nowMs: f.start, sender: f.sender, mx: f.mx });
    assert.equal((await run()).sent, 0); assert.equal(f.prepared.length, 0); assert.equal(f.sent.length, 0);
    assert.equal((await f.allocation(x.a.allocId)).state, 'reserved');
    env.SANAD_DOGFOOD_IDS = '';
    assert.equal((await run()).sent, 1); assert.equal(f.sent.length, 1);
  });
  await scenario('dogfood Gmail uses only the test inbox, fails closed without it, and empty env preserves live recipients', async db => {
    const google = await startFakeGoogle(), kek = fakeKek();
    try {
      const env = { ...baseEnv, SANAD_GOOGLE_CLIENT_ID: FAKE_CLIENT_ID, SANAD_GOOGLE_CLIENT_SECRET: FAKE_CLIENT_SECRET,
        SANAD_GMAIL_TEST_INBOXES: 'staff@example.test' };
      const config = readGmailConfig(env, { kek, endpoints: { auth: 'https://accounts.google.com/o/oauth2/v2/auth',
        token: `${google.url}/token`, revoke: `${google.url}/revoke`, gmail: google.url } }); assert(config);
      const ownerId = conversationIdFor('gateway', 'synthetic-gmail', env), refresh = google.seedGrant({ sub: '12345', email: 'staff@gmail.com' });
      await db.doc('sanad_conversations/' + ownerId).set({ subjectId: 'synthetic', revokedSubjects: [] });
      await db.doc(`${OAUTH.tokens}/${ownerId}`).set({ ownerId, kind: 'customer', subjectId: null, status: 'connected',
        email: 'staff@gmail.com', emailHash: 'synthetic', subHash: 'synthetic', scopes: [...SANAD_GMAIL_SCOPES],
        sealed: await sealSecret(kek, refresh, tokenAad('gmail_refresh', ownerId)), generation: 1, connectedAtMs: nowMs,
        updatedAtMs: nowMs, endedAtMs: null, reason: null } satisfies GmailToken);
      const sender = gmailMailSender({ db, config, env, now: () => nowMs }), bytes = Buffer.from('%PDF-synthetic');
      const message: SanadMailMessage = { applicationId: 'synthetic-test', scope: 'test', to: 'employer@example.test',
        subject: 'Synthetic', body: 'Synthetic', attachment: { fileId: 'synthetic', fileName: 'CV.pdf', bytes, sha256: mailHash(bytes) } };
      assert.equal((await sender.send(ownerId, { ...message, scope: 'live' }, async () => true)).result, 'aborted');
      assert.equal(google.requests.length, 0);
      assert.equal((await sender.send(ownerId, message, async () => true)).result, 'sent');
      const sends = () => google.requests.filter(r => r.path.endsWith('/messages/send'));
      const mime = () => Buffer.from((JSON.parse(sends().at(-1)!.body) as { raw: string }).raw, 'base64url').toString('utf8');
      assert.match(mime(), /To: staff@example\.test/); assert(!mime().includes('employer@example.test'));
      env.SANAD_GMAIL_TEST_INBOXES = '';
      assert.deepEqual(await sender.send(ownerId, { ...message, applicationId: 'synthetic-no-inbox' }, async () => true),
        { result: 'failed_definite', code: 'no_test_inbox' }); assert.equal(sends().length, 1);
      env.SANAD_DOGFOOD_IDS = '';
      assert.equal((await sender.send(ownerId, { ...message, applicationId: 'synthetic-live', scope: 'live' }, async () => true)).result, 'sent');
      assert.match(mime(), /To: employer@example\.test/);
      // A switch made during final authorisation still closes the transport boundary.
      assert.equal((await sender.send(ownerId, { ...message, applicationId: 'synthetic-late', scope: 'live' }, async () => {
        env.SANAD_DOGFOOD_IDS = phone; return true;
      })).result, 'aborted'); assert.equal(sends().length, 2);
    } finally { await google.close(); }
  });
}
main().catch(error => { console.error(error); process.exitCode = 1; });
