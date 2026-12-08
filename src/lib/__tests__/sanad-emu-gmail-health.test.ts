import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { dailyFixture, env } from './sanad-daily-fixtures';
import { runGmailHealth } from '../sanad/gmail/health';
import { runDigests } from '../sanad/daily/digest';
import { markDisconnected, OAUTH, SANAD_GMAIL_SCOPES, readGmailToken, gmailHealthPassPath, type GmailToken } from '../sanad/gmail/oauth';
import { readGmailConfig } from '../sanad/gmail/config';
import { sealSecret, tokenAad } from '../sanad/gmail/token-crypto';
import { summaryGmailReconnectAr } from '../sanad/funnel/copy';
import { reserveAllocation } from '../sanad/alloc/ledger';
import { fakeKek, startFakeGoogle, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET } from './sanad-gmail-fixtures';

async function scenario(name: string, run: (db: Firestore) => Promise<void>) {
  const projectId = `demo-gmail-health-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId), db = getFirestore(app);
  try { await run(db); console.log(`✓ ${name}`); } finally { await db.terminate(); await deleteApp(app); }
}
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped Gmail health: emulator not set'); return; }
  await scenario('morning invalid_grant becomes kit-only, reconnect rides digest once, summary does not repeat', async db => {
    const f = await dailyFixture(db, '2026-11-23', { realDigests: true }), c = await f.customer();
    // Reserve before the token dies. Only the kit may appear in the morning list afterwards.
    const email = await f.offer(c, false, 'email'), kit = await f.offer(c, false, 'kit');
    const google = await startFakeGoogle(), kek = fakeKek();
    try {
      const config = readGmailConfig({ ...env, SANAD_GOOGLE_CLIENT_ID: FAKE_CLIENT_ID, SANAD_GOOGLE_CLIENT_SECRET: FAKE_CLIENT_SECRET },
        { kek, endpoints: { auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: `${google.url}/token`, revoke: `${google.url}/revoke`, gmail: google.url } })!;
      const refresh = google.seedGrant({ sub: 'customer1' }); google.grants.get('customer1')!.revoked = true;
      await db.doc(`${OAUTH.tokens}/${c.convId}`).set({ ownerId: c.convId, kind: 'customer', subjectId: c.subjectId, status: 'connected',
        email: 'customer@gmail.test', emailHash: 'h', subHash: 's', scopes: [...SANAD_GMAIL_SCOPES],
        sealed: await sealSecret(kek, refresh, tokenAad('gmail_refresh', c.convId)), generation: 1,
        connectedAtMs: 1, updatedAtMs: 1, endedAtMs: null, reason: null } satisfies GmailToken);
      const liveEnv = { ...env, SANAD_LIVE_DELIVERY: 'true' }, runtime = { enabled: true, killed: false, dryRun: false };
      const deps = { ...f.deps, env: liveEnv, runtime, gmailConfig: config, adminIds: async () => [], push: async () => {},
        alertOwner: async () => ({ ok: true as const }) };
      const morning = f.start - 2 * 60 * 60_000;
      await runGmailHealth(deps, { nowMs: morning });
      assert.equal((await readGmailToken(db, c.convId))!.reason, 'invalid_grant');
      assert.equal(google.requests.filter(r => r.path === '/token').length, 1);
      assert.equal(google.sentRaw.length, 0); assert(google.requests.every(r => r.path === '/token'));
      await db.doc(`sanad_alloc_runs/${f.ymd}`).set({ state: 'complete' });
      // A second customer whose grant died before the list and who has no kit allocation (the pass runs at list time).
      const empty = await f.customer();
      await db.doc(`${OAUTH.tokens}/${empty.convId}`).set({ ...(await readGmailToken(db, c.convId))!, ownerId: empty.convId,
        subjectId: empty.subjectId, status: 'connected', reconnectNotice: null, healthDay: null });
      await markDisconnected(db, empty.convId, { generation: 1, reason: 'scope_removed', nowMs: morning });
      await runDigests(deps, { nowMs: f.start });
      const digest = (await kit.digestRef.get()).data()!;
      assert.deepEqual(digest.items.map((i: { channel: string }) => i.channel), ['kit']);
      assert(digest.gmailReconnect.includes(summaryGmailReconnectAr())); assert(digest.gmailReconnect.includes('/connect/'));
      const outbox = () => db.collection('sanad_outbox').where('convId', '==', c.convId).get();
      assert.equal((await outbox()).docs.filter(d => d.data().text.includes(summaryGmailReconnectAr())).length, 1);
      await f.summaries();
      assert.equal((await outbox()).docs.filter(d => d.data().text.includes(summaryGmailReconnectAr())).length, 1);
      assert.equal((await f.allocation(email.a.allocId)).ackDeadlineMs, email.a.ackDeadlineMs, '#85 deadline unchanged');
      const emptyDigest = (await db.doc(`sanad_digests/${empty.convId}_${f.ymd}`).get()).data()!;
      assert.deepEqual(emptyDigest.items, []); assert(emptyDigest.gmailReconnect.includes('/connect/'));
      assert(emptyDigest.turnCommittedAtMs != null, 'zero kit allocations still get the morning turn');
      await f.summaries();
      const emptyNotices = await db.collection('sanad_outbox').where('convId', '==', empty.convId).get();
      assert.equal(emptyNotices.docs.filter(d => d.data().text.includes(summaryGmailReconnectAr())).length, 1);
      // Reservation backstop refuses a new email allocation if a stale snapshot selected it.
      await db.doc(`sanad_allocations/${email.a.allocId}`).delete();
      assert.deepEqual(await reserveAllocation(db, { convId: c.convId, vacancyId: email.a.vacancyId, channel: 'email',
        sourcePostingId: email.a.sourcePostingId, score: 99, tieBreak: c.convId, policyVersion: 'test', runId: 'test', nowMs: f.start }),
        { status: 'refused', reason: 'gmail_disconnected' });
    } finally { await google.close(); }
  });
  await scenario('bounded daily pass retries transient refreshes, excludes owner controls/test/sim, alerts once above 20%', async db => {
    const f = await dailyFixture(db), google = await startFakeGoogle(), kek = fakeKek();
    try {
      const config = readGmailConfig({ ...env, SANAD_GOOGLE_CLIENT_ID: FAKE_CLIENT_ID, SANAD_GOOGLE_CLIENT_SECRET: FAKE_CLIENT_SECRET },
        { kek, endpoints: { auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: `${google.url}/token`, revoke: `${google.url}/revoke`, gmail: google.url } })!;
      const customers = [];
      for (let i = 0; i < 6; i++) {
        const c = await f.customer(), refresh = google.seedGrant({ sub: String(i) }); customers.push(c);
        await db.doc(`${OAUTH.tokens}/${c.convId}`).set({ ownerId: c.convId, kind: 'customer', subjectId: c.subjectId, status: 'connected',
          email: `private-${i}@gmail.test`, emailHash: 'h', subHash: String(i), scopes: [...SANAD_GMAIL_SCOPES],
          sealed: await sealSecret(kek, refresh, tokenAad('gmail_refresh', c.convId)), generation: 1,
          connectedAtMs: 1, updatedAtMs: 1, endedAtMs: null, reason: null } satisfies GmailToken);
      }
      await db.doc(`sanad_subscriptions/${customers[4].convId}`).update({ test: true });
      await customers[5].ref.update({ transport: 'sim' });
      const liveEnv = { ...env, SANAD_LIVE_DELIVERY: 'true' }, runtime = { enabled: true, killed: false, dryRun: false };
      const messages: string[] = [];
      const deps = { db, env: liveEnv, runtime, gmailConfig: config, adminIds: async () => [], push: async () => {},
        alertOwner: async (text: string) => { messages.push(text); return { ok: true as const }; } };
      const nowMs = f.start - 2 * 60 * 60_000;
      for (const control of [{ ...runtime, dryRun: true }, { ...runtime, killed: true }, { ...runtime, enabled: false }])
        await runGmailHealth({ ...deps, runtime: control }, { nowMs });
      await runGmailHealth({ ...deps, env }, { nowMs });
      assert.equal(google.requests.length, 0); assert.equal((await db.doc(gmailHealthPassPath(f.ymd)).get()).exists, false);
      // Every candidate gets a transient 503 on the first pass; no grant changes status.
      google.script('/token', ...Array.from({ length: 4 }, () => ({ status: 503 })));
      await runGmailHealth(deps, { nowMs, budgetMs: 20_000 });
      assert.equal(google.requests.length, 4); assert.equal(messages.length, 0);
      for (const c of customers) assert.equal((await readGmailToken(db, c.convId))!.status, 'connected');
      await runGmailHealth(deps, { nowMs: nowMs + 60_000, budgetMs: 20_000 });
      assert.equal(google.requests.length, 8, 'transients retry on next tick');
      await runGmailHealth(deps, { nowMs: nowMs + 120_000 }); assert.equal(google.requests.length, 8, 'successful daily pass does no more refreshes');
      // Late-day failures are included without another subscriber scan/refresh.
      for (const c of customers.slice(0, 3)) await markDisconnected(db, c.convId, { generation: 1, reason: 'invalid_grant', nowMs: f.start });
      const late = await f.customer();
      await db.doc(`${OAUTH.tokens}/${late.convId}`).set({ ...(await readGmailToken(db, customers[3].convId))!,
        ownerId: late.convId, subjectId: late.subjectId, healthDay: null });
      await markDisconnected(db, late.convId, { generation: 1, reason: 'invalid_grant', nowMs: f.start });
      const totals = (await db.doc(gmailHealthPassPath(f.ymd)).get()).data()!;
      assert.deepEqual([totals.connected, totals.disconnected], [5, 4], 'late connections/failures join the same daily aggregate');
      await runGmailHealth(deps, { nowMs: f.start }); await runGmailHealth(deps, { nowMs: f.start + 60_000 });
      assert.equal(messages.length, 1); assert(messages[0].includes('Testing')); assert(!messages[0].includes('private-'));
      assert(!messages[0].includes('@')); assert.equal(google.requests.length, 8);
    } finally { await google.close(); }
  });
  await scenario('scope removed and undecryptable grants disconnect; customer revocation gets a notice, staff/erasure do not', async db => {
    const f = await dailyFixture(db), google = await startFakeGoogle(), kek = fakeKek();
    try {
      const config = readGmailConfig({ ...env, SANAD_GOOGLE_CLIENT_ID: FAKE_CLIENT_ID, SANAD_GOOGLE_CLIENT_SECRET: FAKE_CLIENT_SECRET },
        { kek, endpoints: { auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: `${google.url}/token`, revoke: `${google.url}/revoke`, gmail: google.url } })!;
      const customers = [];
      for (const reason of ['scope_removed', 'token_unopenable', 'customer', 'erasure', 'staff']) {
        const c = await f.customer(); customers.push({ ...c, reason });
        const refresh = google.seedGrant({ sub: c.convId, scope: reason === 'scope_removed' ? 'openid email' : undefined });
        await db.doc(`${OAUTH.tokens}/${c.convId}`).set({ ownerId: c.convId, kind: 'customer', subjectId: c.subjectId, status: 'connected',
          email: 'private@gmail.test', emailHash: 'h', subHash: 's', scopes: [...SANAD_GMAIL_SCOPES],
          sealed: reason === 'token_unopenable' ? null : await sealSecret(kek, refresh, tokenAad('gmail_refresh', c.convId)), generation: 1,
          connectedAtMs: 1, updatedAtMs: 1, endedAtMs: null, reason: null } satisfies GmailToken);
        if (['customer', 'erasure', 'staff'].includes(reason))
          await markDisconnected(db, c.convId, { generation: 1, reason, nowMs: f.start - 2 * 60 * 60_000 });
      }
      await runGmailHealth({ ...f.deps, env: { ...env, SANAD_LIVE_DELIVERY: 'true' },
        runtime: { enabled: true, killed: false, dryRun: false }, gmailConfig: config,
        adminIds: async () => [], push: async () => {}, alertOwner: async () => ({ ok: true as const }) },
      { nowMs: f.start - 2 * 60 * 60_000, budgetMs: 20_000 });
      for (const c of customers) {
        const t = (await readGmailToken(db, c.convId))!;
        assert.equal(t.status, 'disconnected'); assert.equal(t.reason, c.reason);
        assert.equal(!!t.reconnectNotice, !['erasure', 'staff'].includes(c.reason));
      }
      assert(google.requests.every(r => r.path === '/token')); assert.equal(google.sentRaw.length, 0);
    } finally { await google.close(); }
  });
}
main().catch(e => { console.error(e); process.exitCode = 1; });
