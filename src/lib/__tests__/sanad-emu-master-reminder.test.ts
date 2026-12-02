import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { cairoAt } from '../sanad/alloc/config';
import { DEFAULT_DAILY_CONFIG } from '../sanad/daily/config';
import { runDigests } from '../sanad/daily/digest';
import { runMasterReminders } from '../sanad/daily/master-reminders';
import { MASTER_REMINDERS, MASTER_REMINDER_VERSIONS } from '../sanad/daily/master-reminder-store';
import { dailyAdminView } from '../sanad/daily/admin';
import { finishMaster } from '../sanad/cv/master';
import { readMaster, saveMasterVersion } from '../sanad/cv/store';
import { storeMasterPdf } from '../sanad/cv/store-pdf';
import { initialFunnelState } from '../sanad/funnel/engine';
import { ensureConversation, readTranscript } from '../sanad/funnel/store';
import { runFunnelTurn } from '../sanad/funnel/runner';
import { conversationIdFor, numberHashFor } from '../sanad/funnel/ids';
import { MASTER_APPROVAL_REMINDER } from '../sanad/funnel/copy';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { dispatchSanadOutbox, type DispatchDeps } from '../sanad/gateway/dispatch';
import { fixtureMaster } from './sanad-cv-helpers';
import { tinyPdf } from './sanad-funnel-fixtures';

const day = '2026-11-23', nowMs = cairoAt(day, '10:00'), session = 'synthetic-reminder-session';
const runtime = { enabled: true, killed: false, dryRun: false };
const config = { ...DEFAULT_DAILY_CONFIG, enabled: true };
const env = { NODE_ENV: 'production' as const, SANAD_ENABLED: 'true', SANAD_DRY_RUN: 'false',
  SANAD_ID_PEPPER: 'synthetic-reminder-pepper-'.repeat(3), SANAD_GATEWAY_SESSIONS: session };
let serial = 0;
async function fixture(db: Firestore) {
  const blobStore = memoryBlobStore(), deps = { db, blobStore, env, runtime };
  await db.doc('sanad_config/daily').set(config);
  await db.doc('sanad_config/runtime').set({ dryRun: false, killed: false });
  async function customer(transport: 'sim' | 'gateway' = 'sim') {
    const chatKey = `synthetic-reminder-${++serial}`, numberKey = chatKey;
    const convId = conversationIdFor(transport, chatKey, env), gatewayId = `synthetic-gateway-${serial}`;
    const conv = await ensureConversation(db, { convId, transport, numberHash: numberHashFor(numberKey, env), nowMs: nowMs - 1000,
      synthetic: true, sim: { staffUid: 'synthetic-staff', label: chatKey },
      ...(transport === 'gateway' ? { gateway: { conversationId: gatewayId, session } } : {}) });
    const master = await fixtureMaster();
    assert((await saveMasterVersion(db, convId, conv.subjectId, master, { expectedVersion: 0, origin: 'extracted', nowMs: nowMs - 1000 })).ok);
    assert((await storeMasterPdf({ db, store: blobStore }, convId, { masterHash: master.hash, pdf: tinyPdf(), pages: 1, lang: 'en', nowMs: nowMs - 1000 })).ok);
    const state = initialFunnelState({ nowMs: nowMs - 1000, synthetic: true });
    state.stage = 'cv_review';
    state.consent = { version: 'test', atMs: nowMs - 1000, inboundId: 'consent', reply: '1' };
    state.paid = { activationId: 'synthetic-paid', atMs: nowMs - 1000, by: 'staff' };
    state.applyConsent = { ...state.consent, decision: 'granted' };
    state.master = { status: 'awaiting', hash: master.hash, version: master.version, editRounds: 0, failures: 0,
      offered: { hash: master.hash, version: master.version, sentAtMs: nowMs - 13 * 3_600_000 } };
    const ref = db.doc(`sanad_conversations/${convId}`);
    await ref.update({ state });
    await db.doc(`sanad_subscriptions/${convId}`).set({ status: 'active', endsAtMs: cairoAt('2027-01-01', '00:00'), expiredAtMs: null });
    if (transport === 'gateway') {
      await db.doc(`gateway_conversations/${gatewayId}`).set({ clientPhone: '+201001234567', sanad: {
        owner: 'sanad', seq: 1, reason: 'moderator_transfer', decidedBy: 'staff', sinceMs: nowMs - 1000, protected: true,
      } });
      await db.doc(`gateway_sessions/${session}`).set({ status: 'WORKING' });
      await db.doc(`sanad_gateway_sessions/${session}`).set({ mode: 'transfer_only' });
    }
    return { convId, ref, master, gatewayId, state,
      send: (text: string) => runFunnelTurn({ ...deps, nowMs: nowMs + 60_000 }, { transport, chatKey, numberKey,
        input: { kind: 'inbound', adLead: false, message: { id: `synthetic-in-${++serial}`, text, kind: 'text', atMs: nowMs + 60_000, file: null } } }),
    };
  }
  const run = (atMs = nowMs) => runDigests(deps, { nowMs: atMs, budgetMs: 45_000 });
  const dispatch = (patch: Partial<DispatchDeps> = {}) => dispatchSanadOutbox({ db, env: { ...env, SANAD_DOGFOOD_IDS: '201001234567' }, now: () => nowMs,
    sleep: async () => {}, runtimeFresh: async () => runtime,
    claimSlot: async () => ({ allowed: true, reason: 'test' }), recordSuccess: async () => {}, recordFailure: async () => {},
    send: async (_s, _a, _t, before) => { assert(await before()); return `synthetic-sent-${++serial}`; }, mirror: async () => {}, ...patch,
  }, { budgetMs: 10_000 });
  return { db, deps, blobStore, customer, run, dispatch };
}
async function scenario(label: string, test: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
  const id = `demo-reminder-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId: id }, id);
  try { await test(await fixture(getFirestore(app))); console.log(`✓ ${label}`); } finally { await deleteApp(app); }
}
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped master reminder emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  await scenario('one reminder per Cairo day even with concurrent ticks; no allocations required', async f => {
    const c = await f.customer();
    const before = (await c.ref.get()).data()!.state;
    await Promise.all([f.run(), f.run()]); await f.run();
    assert.equal((await f.db.collection(MASTER_REMINDERS).get()).size, 1);
    assert.deepEqual((await readTranscript(f.db, c.convId)).map(m => m.text), [MASTER_APPROVAL_REMINDER]);
    assert.deepEqual((await c.ref.get()).data()!.state, before, 'reminder preserves the review grammar and offered PDF');
    await f.run(cairoAt('2026-11-24', '09:00'));
    assert.equal((await readTranscript(f.db, c.convId)).length, 2);
    const view = await dailyAdminView(f.db, day, env);
    assert.equal(view.masterApproval.waiting, 1); assert.equal(view.masterApproval.sentToday, 1);
  });
  await scenario('three reminders per hash; a changed hash gets a fresh allowance', async f => {
    const c = await f.customer();
    for (const ymd of [day, '2026-11-24', '2026-11-25', '2026-11-26']) await f.run(cairoAt(ymd, '10:00'));
    assert.equal((await readTranscript(f.db, c.convId)).length, 3);
    const next = structuredClone(c.master); next.version++; next.clauses[0].text = 'Another Synthetic Name';
    next.clauses[0].origin = 'customer_edit'; next.clauses[0].verbatim = true; finishMaster(next);
    assert((await saveMasterVersion(f.db, c.convId, (await c.ref.get()).data()!.subjectId, next,
      { expectedVersion: 1, origin: 'customer_edit', nowMs })).ok);
    assert((await storeMasterPdf({ db: f.db, store: f.blobStore }, c.convId,
      { masterHash: next.hash, pdf: tinyPdf(), pages: 1, lang: 'en', nowMs })).ok);
    await c.ref.update({ 'state.master.hash': next.hash, 'state.master.version': 2,
      'state.master.offered': { hash: next.hash, version: 2, sentAtMs: nowMs } });
    // The 11-26 pass is already complete; the new hash is reminded on the next working day.
    await f.run(cairoAt('2026-11-29', '10:00'));
    assert.equal((await readTranscript(f.db, c.convId)).length, 4);
    assert.equal((await f.db.collection(MASTER_REMINDER_VERSIONS).get()).size, 2);
  });
  await scenario('outside window makes zero reminder database calls', async f => {
    const db = new Proxy(f.db, { get() { throw new Error('Outside window touched Firestore'); } });
    for (const [atMs, holidays] of [[cairoAt(day, '08:59'), undefined], [cairoAt('2026-11-27', '10:00'), undefined],
      [cairoAt('2026-11-28', '10:00'), undefined], [nowMs, new Set([day])]] as const) {
      assert.equal((await runMasterReminders({ ...f.deps, db }, { nowMs: atMs, config, holidays })).attempted, 0);
    }
    await f.customer();
    await f.run(cairoAt(day, '08:59'));
    await runDigests(f.deps, { nowMs, loadHolidays: async () => new Set([day]) });
    assert.equal((await f.db.collection(MASTER_REMINDERS).get()).size, 0);
  });
  await scenario('a crash after atomic commit cannot duplicate a reminder on retry', async f => {
    const c = await f.customer(); let fail = true;
    const db = new Proxy(f.db, { get(target, key) {
      if (key === 'runTransaction') return async (callback: Parameters<Firestore['runTransaction']>[0]) => {
        let reminderCreated = false;
        const result = await target.runTransaction(tx => callback(new Proxy(tx, { get(transaction, method) {
          if (method === 'create') return (...args: Parameters<typeof tx.create>) => {
            if (args[0].parent.id === MASTER_REMINDERS) reminderCreated = true;
            return transaction.create(...args);
          };
          const value = Reflect.get(transaction, method); return typeof value === 'function' ? value.bind(transaction) : value;
        } })));
        if (reminderCreated && fail) { fail = false; throw new Error('Synthetic crash after commit'); }
        return result;
      };
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } });
    await runDigests({ ...f.deps, db }, { nowMs }); await f.run();
    assert.equal((await readTranscript(f.db, c.convId)).length, 1);
    assert.equal((await f.db.collection(MASTER_REMINDERS).get()).size, 1);
  });
  await scenario('one query of at most 200 candidates per tick; cursor advances beyond the first page', async f => {
    const batch = f.db.batch();
    for (let n = 0; n < 205; n++) batch.set(f.db.doc(`sanad_cv_masters/candidate_${String(n).padStart(3, '0')}`),
      { status: 'awaiting_approval', current: { hash: '0'.repeat(64), version: 1 } });
    await batch.commit();
    let queries = 0, read = 0;
    const db = new Proxy(f.db, { get(target, key) {
      if (key === 'collection') return (path: string) => {
        const wrap = (q: object): object => new Proxy(q, { get(query, method) {
          if (method === 'get') return async () => {
            queries++; const snap = await (query as FirebaseFirestore.Query).get(); read += snap.size; assert(snap.size <= 200); return snap;
          };
          const value = Reflect.get(query, method);
          return typeof value === 'function' ? (...args: unknown[]) => {
            const result = value.apply(query, args); return ['where', 'orderBy', 'select', 'limit', 'startAfter'].includes(String(method)) ? wrap(result) : result;
          } : value;
        } });
        return path === 'sanad_cv_masters' ? wrap(target.collection(path)) : target.collection(path);
      };
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } });
    await runMasterReminders({ ...f.deps, db }, { nowMs, config, budgetMs: 45_000 });
    assert.equal(queries, 1); assert.equal(read, 200);
    await runMasterReminders({ ...f.deps, db }, { nowMs, config, budgetMs: 45_000 });
    assert.equal(queries, 2); assert.equal(read, 205);
  });
  for (const guard of ['stop', 'erasure', 'purge', 'revoked', 'customer_kill', 'global_kill', 'handoff', 'inactive', 'no_consent',
    'unpaid', 'expired', 'subscription', 'editing', 'not_offered', 'dry', 'gateway_stop', 'optout', 'dogfood'] as const) {
    await scenario(`skips ${guard} without consuming a reminder`, async f => {
      const gateway = ['gateway_stop', 'optout', 'dogfood'].includes(guard), c = await f.customer(gateway ? 'gateway' : 'sim');
      if (guard === 'stop') await c.ref.update({ 'state.stoppedAtMs': nowMs });
      if (guard === 'erasure') await c.ref.update({ 'state.erasureRequestedAtMs': nowMs });
      if (guard === 'purge') await c.ref.update({ purge: { dueAtMs: nowMs, reason: 'erasure' } });
      if (guard === 'revoked') await f.db.doc(`sanad_file_subjects/${(await c.ref.get()).data()!.subjectId}`).set({ revoked: true });
      if (guard === 'customer_kill') await f.db.doc(`sanad_customer_kills/${c.convId}`).set({ killed: true });
      if (guard === 'global_kill') await f.db.doc('sanad_config/runtime').update({ killed: true });
      if (guard === 'handoff') await c.ref.update({ 'state.owner': 'human' });
      if (guard === 'inactive') await c.ref.update({ 'state.stage': 'onboarding' });
      if (guard === 'no_consent') await c.ref.update({ 'state.consent': null });
      if (guard === 'unpaid') await c.ref.update({ 'state.paid': null });
      if (guard === 'expired') await c.ref.update({ 'state.expiredAtMs': nowMs });
      if (guard === 'subscription') await f.db.doc(`sanad_subscriptions/${c.convId}`).update({ endsAtMs: nowMs });
      if (guard === 'editing') await c.ref.update({ 'state.master.status': 'editing' });
      if (guard === 'not_offered') await c.ref.update({ 'state.master.offered': null });
      if (guard === 'dry') await f.db.doc('sanad_config/runtime').update({ dryRun: true });
      if (guard === 'gateway_stop') await f.db.doc(`gateway_conversations/${c.gatewayId}`).update({ 'sanad.stopInboundAtMs': nowMs });
      if (guard === 'optout') await f.db.doc(`gateway_conversations/${c.gatewayId}`).update({ optedOut: true });
      await runDigests({ ...f.deps, ...(guard === 'dogfood' ? { env: { ...env, SANAD_DOGFOOD_IDS: '201009999999' } } : {}) }, { nowMs });
      assert.equal((await f.db.collection(MASTER_REMINDERS).get()).size, 0);
      assert.equal((await f.db.collection(MASTER_REMINDER_VERSIONS).get()).size, 0);
      assert.equal((await f.db.collection('sanad_outbox').get()).size, 0);
    });
  }
  await scenario('1 after a reminder still approves the stored master; 2 still opens editing', async f => {
    const c = await f.customer(), edit = await f.customer(); await f.run();
    const result = await c.send('1'); assert.equal(result.status, 'ok');
    if (result.status === 'ok') assert.equal(result.state.stage, 'active');
    assert.equal((await readMaster(f.db, c.convId))?.status, 'approved');
    const editing = await edit.send('2'); assert.equal(editing.status, 'ok');
    if (editing.status === 'ok') { assert.equal(editing.state.stage, 'cv_review'); assert.equal(editing.state.master?.status, 'editing'); }
  });
  await scenario('gateway reminders are proactive; sent counter excludes queued/dry messages', async f => {
    await f.customer('gateway'); await f.run(); await f.run();
    const rows = await f.db.collection('sanad_outbox').get(); assert.equal(rows.size, 1);
    assert.equal(rows.docs[0].data().kind, 'proactive'); assert(rows.docs[0].data().masterReminderId);
    assert.equal((await dailyAdminView(f.db, day, env)).masterApproval.sentToday, 0);
    assert.equal((await f.dispatch()).sent, 1);
    assert.equal((await dailyAdminView(f.db, day, env)).masterApproval.sentToday, 1);
  });
  for (const guard of ['stop', 'handoff', 'approval', 'new_hash', 'dry', 'customer_kill', 'global_kill', 'dogfood'] as const) {
    await scenario(`dispatcher rechecks ${guard} after enqueue`, async f => {
      const c = await f.customer('gateway'); await f.run();
      if (guard === 'stop') await c.ref.update({ 'state.stoppedAtMs': nowMs });
      if (guard === 'handoff') await c.ref.update({ 'state.owner': 'human' });
      if (guard === 'approval') await f.db.doc(`sanad_cv_masters/${c.convId}`).update({ status: 'approved' });
      if (guard === 'new_hash') await f.db.doc(`sanad_cv_masters/${c.convId}`).update({ 'current.hash': '0'.repeat(64) });
      if (guard === 'customer_kill') await f.db.doc(`sanad_customer_kills/${c.convId}`).set({ killed: true });
      let calls = 0;
      await f.dispatch({ send: async () => { calls++; return 'unexpected'; },
        ...(guard === 'dry' ? { runtimeFresh: async () => ({ ...runtime, dryRun: true }) } : {}),
        ...(guard === 'global_kill' ? { runtimeFresh: async () => ({ ...runtime, killed: true, enabled: false }) } : {}),
        ...(guard === 'dogfood' ? { env: { ...env, SANAD_DOGFOOD_IDS: '201009999999' } } : {}),
      });
      assert.equal(calls, 0); assert.equal((await dailyAdminView(f.db, day, env)).masterApproval.sentToday, 0);
    });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
