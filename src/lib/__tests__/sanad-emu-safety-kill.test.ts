import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { DEFAULT_ALLOC_CONFIG } from '../sanad/alloc/config';
import { loadAllocationSnapshot } from '../sanad/alloc/snapshot';
import { DEFAULT_MATCH_POLICY } from '../sanad/match/policy';
import { runDigests } from '../sanad/daily/digest';
import { digestIdFor } from '../sanad/daily/store';
import { dispatchSanadOutbox, type DispatchDeps } from '../sanad/gateway/dispatch';
import { readCustomerKill, setCustomerKill, setRuntimeSwitch } from '../sanad/safety/kill';
import { resolveSanadRuntime } from '../sanad/config';
import { cancelAuthorisation } from '../sanad/alloc/ledger';
import { customerDayKey, scopedKey } from '../sanad/alloc/keys';
import type { SanadMailSender } from '../sanad/daily/sender';
import { dailyFixture, env, runtime, session } from './sanad-daily-fixtures';

type Fixture = Awaited<ReturnType<typeof dailyFixture>>;
async function scenario(label: string, test: (f: Fixture) => Promise<void>, options: { realDigests?: boolean } = {}) {
  const projectId = `demo-kill-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId);
  try { await test(await dailyFixture(getFirestore(app), undefined, options)); console.log(`✓ ${label}`); }
  finally { await deleteApp(app); }
}
const kill = (db: Firestore, convId: string, killed: boolean, by = 'admin-slot-b') =>
  setCustomerKill(db, { convId, killed, reason: 'quality', by, nowMs: Date.now() });

/** A wet transport double for one blue/green slot: every check is its own fresh Firestore read, never a cache. */
function slotDeps(db: Firestore, nowMs: number, hooks: { onClaim?: () => Promise<void>; onSend?: () => Promise<void>; sends: string[] }): DispatchDeps {
  return { db, env, now: () => nowMs, sleep: async () => {},
    // Wet on purpose (a fake transport): only the kill flags come from Firestore, read fresh on every call.
    runtimeFresh: async () => ({ ...resolveSanadRuntime(env, (await db.doc('sanad_config/runtime').get()).data() ?? null), dryRun: false }),
    claimSlot: async () => { await hooks.onClaim?.(); return { allowed: true, reason: 'ok' }; },
    recordSuccess: async () => {}, recordFailure: async () => {}, mirror: async () => {},
    send: async (_s, _a, text, beforeSend) => { await hooks.onSend?.(); if (!await beforeSend()) return { aborted: true }; hooks.sends.push(text); return `p-${randomUUID()}`; } };
}
async function queueReply(f: Fixture, c: Awaited<ReturnType<Fixture['customer']>>, nowMs: number, text = 'رد سند') {
  const ref = f.db.collection('sanad_outbox').doc(`entry_${randomUUID()}`);
  await ref.set({ convId: c.convId, gatewayConversationId: c.gatewayId, session, kind: 'reply', text, ownerSeq: 1,
    createdAtMs: nowMs - 100, triggerAtMs: nowMs - 100, control: null, turnKey: 'turn', index: 0, notBeforeMs: nowMs - 100,
    attempts: 0, lease: null, status: 'queued' });
  return ref;
}

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped safety kill emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }

  await scenario('switch writers: audited, unchanged/unknown refused, fixed reasons only, dry stays the default', async f => {
    const c = await f.customer();
    assert.deepEqual(await setCustomerKill(f.db, { convId: c.convId, killed: true, reason: 'nope' as never, by: 'a', nowMs: 1 }), { ok: false, error: 'invalid_input' });
    assert.deepEqual(await setCustomerKill(f.db, { convId: 'missing', killed: true, reason: 'other', by: 'a', nowMs: 1 }), { ok: false, error: 'not_found' });
    assert.deepEqual(await kill(f.db, c.convId, false), { ok: false, error: 'unchanged' });
    assert.deepEqual(await kill(f.db, c.convId, true), { ok: true });
    assert.equal(await readCustomerKill(f.db, c.convId), true);
    assert.deepEqual(await kill(f.db, c.convId, true), { ok: false, error: 'unchanged' });
    assert.deepEqual(await kill(f.db, c.convId, false), { ok: true });
    assert.equal(await readCustomerKill(f.db, c.convId), false);
    const audits = await f.db.collection('sanad_config_audit').where('doc', '==', 'customer_kill').get();
    assert.equal(audits.size, 2);
    assert.equal(await readCustomerKill(f.db, 'bad/id'), true, 'an unreadable id fails closed');
    // A missing runtime doc is dry and not killed; flipping either way is audited and idempotent.
    assert.deepEqual(await setRuntimeSwitch(f.db, { key: 'dryRun', value: true, by: 'a', nowMs: 1 }), { ok: false, error: 'unchanged' });
    assert.deepEqual(await setRuntimeSwitch(f.db, { key: 'killed', value: true, by: 'a', nowMs: 2 }), { ok: true });
    assert.equal((await f.db.doc('sanad_config/runtime').get()).data()!.killed, true);
    assert.equal(resolveSanadRuntime({ SANAD_ENABLED: 'true' }, (await f.db.doc('sanad_config/runtime').get()).data()!).enabled, false);
    assert.deepEqual(await setRuntimeSwitch(f.db, { key: 'dryRun', value: false, by: 'a', nowMs: 3 }), { ok: true });
    // The doc alone never allows real sends.
    assert.equal(resolveSanadRuntime({ SANAD_ENABLED: 'true', NODE_ENV: 'production' }, { dryRun: false }).dryRun, true);
  });

  await scenario('dispatcher: a kill flipped by the other slot right before the HTTP call stops the send; queued turns are dropped', async f => {
    const c = await f.customer(), other = await f.customer(), now = f.evening + 60_000, sends: string[] = [];
    const entry = await queueReply(f, c, now), untouched = await queueReply(f, other, now, 'رد لعميل تاني');
    // Slot A passed every check and claimed the number slot; slot B's admin kills the customer inside the last window.
    for (const hook of ['onClaim', 'onSend'] as const) {
      if (hook === 'onSend') await setCustomerKill(f.db, { convId: c.convId, killed: false, by: 'admin', nowMs: now - 200 });
      const ref = hook === 'onClaim' ? entry : await queueReply(f, c, now, 'رد تاني');
      await dispatchSanadOutbox(slotDeps(f.db, now, { sends, [hook]: async () => { await kill(f.db, c.convId, true); } }),
        { gatewayConversationId: c.gatewayId });
      assert.deepEqual(sends, [], hook);
      const data = (await ref.get()).data()!;
      assert.equal(data.status, 'cancelled', hook); assert.equal(data.reason, 'customer_killed', hook);
    }
    // Another customer is untouched by this kill, through a second slot.
    await dispatchSanadOutbox(slotDeps(f.db, now, { sends }), { gatewayConversationId: other.gatewayId });
    assert.deepEqual(sends, ['رد لعميل تاني']); assert.equal((await untouched.get()).data()!.status, 'sent');
    // While killed nothing new goes either; after the lift the next reply goes.
    const later = await queueReply(f, c, now + 1000, 'رد بعد الإيقاف');
    await dispatchSanadOutbox(slotDeps(f.db, now + 1000, { sends }), { gatewayConversationId: c.gatewayId });
    assert.equal((await later.get()).data()!.status, 'cancelled'); assert.equal(sends.length, 1);
    const held = await queueReply(f, c, now + 1200);
    await setCustomerKill(f.db, { convId: c.convId, killed: false, by: 'admin', nowMs: now + 1500 });
    await dispatchSanadOutbox(slotDeps(f.db, now + 1600, { sends }), { gatewayConversationId: c.gatewayId });
    assert.equal((await held.get()).data()!.reason, 'customer_killed');
    assert.equal(sends.length, 1);
    const afterLift = await queueReply(f, c, now + 2000, 'رد بعد الرجوع');
    await dispatchSanadOutbox(slotDeps(f.db, now + 2000, { sends }), { gatewayConversationId: c.gatewayId });
    assert.equal((await afterLift.get()).data()!.status, 'sent'); assert.deepEqual(sends.at(-1), 'رد بعد الرجوع');
  });

  await scenario('dispatcher: the global kill flipped by the other slot stops the send and keeps the entry queued', async f => {
    const c = await f.customer(), now = f.evening + 60_000, sends: string[] = [];
    const entry = await queueReply(f, c, now);
    await dispatchSanadOutbox(slotDeps(f.db, now, { sends, onClaim: async () => {
      await setRuntimeSwitch(f.db, { key: 'killed', value: true, by: 'admin-slot-b', nowMs: now });
    } }), { gatewayConversationId: c.gatewayId });
    assert.deepEqual(sends, []);
    assert.equal((await entry.get()).data()!.status, 'queued'); assert.equal((await entry.get()).data()!.reason, 'runtime_off');
    await setRuntimeSwitch(f.db, { key: 'killed', value: false, by: 'admin', nowMs: now });
    await dispatchSanadOutbox(slotDeps(f.db, now, { sends }), { gatewayConversationId: c.gatewayId });
    assert.equal((await entry.get()).data()!.status, 'sent');
  });

  await scenario('mail queue: a killed customer is not prepared or sent; a kill at the final check stops the send; the lift resumes', async f => {
    const x = await f.offer();
    await kill(f.db, x.convId, true);
    await f.run(f.start);
    assert.equal(f.sent.length, 0); assert.equal(f.prepared.length, 0, 'no preparation (no model spend) while killed');
    assert.equal((await f.allocation(x.a.allocId)).state, 'reserved', 'an approved email waits; it is not released');
    await kill(f.db, x.convId, false);
    // Flip between preparation and the transport, from the other slot.
    const prepare = f.deps.prepare!;
    f.deps.prepare = async (...args) => { const r = await prepare(...args); await kill(f.db, x.convId, true); return r; };
    await f.run(f.start + 60_000);
    assert.equal(f.sent.length, 0); assert.equal((await f.allocation(x.a.allocId)).state, 'reserved');
    f.deps.prepare = prepare;
    await kill(f.db, x.convId, false);
    await f.run(f.start + 120_000);
    assert.equal(f.sent.length, 1); assert.equal((await f.allocation(x.a.allocId)).state, 'consumed');
  });

  await scenario('builders: no summary and no allocation profile for a killed customer', async f => {
    const killed = await f.offer(undefined, false), kept = await f.offer(undefined, false);
    await kill(f.db, killed.convId, true);
    // Summary: built for the other customer only.
    await f.summaries();
    assert.equal((await killed.summaryRef.get()).exists, false); assert.equal((await kept.summaryRef.get()).exists, true);
    // Allocation snapshot skips the killed subscriber.
    const snapshot = await loadAllocationSnapshot(f.db, { nowMs: f.start, config: { ...DEFAULT_ALLOC_CONFIG, enabled: true }, policy: { ...DEFAULT_MATCH_POLICY } });
    const ids = snapshot.profiles.map(p => p.convId);
    assert(!ids.includes(killed.convId)); assert(ids.includes(kept.convId));
  });
  await scenario('late customer and global kills return authorised mail to reserved and send after lift', async f => {
    for (const scope of ['customer', 'global'] as const) {
      const x = await f.offer();
      const flip = async (value: boolean) => {
        if (scope === 'customer') await kill(f.db, x.convId, value);
        else await setRuntimeSwitch(f.db, { key: 'killed', value, by: 'admin-slot-b', nowMs: f.start });
      };
      const sender: SanadMailSender = { kind: 'gmail', async send(convId, message, authorise) {
        assert.equal((await f.allocation(x.a.allocId)).state, 'authorised');
        await flip(true);
        return f.sender.send(convId, message, authorise);
      } };
      const approval = (await f.db.doc(`sanad_tailored/${x.a.applicationId}`).get()).data()?.approval;
      const before = f.sent.length;
      await f.run(f.start, { sender });
      const a = await f.allocation(x.a.allocId);
      assert.equal(f.sent.length, before); assert.equal(a.state, 'reserved'); assert(a.approvedAtMs !== null);
      assert.deepEqual((await f.db.doc(`sanad_tailored/${x.a.applicationId}`).get()).data()?.approval, approval);
      const day = f.db.doc(`sanad_alloc_customer_day/${customerDayKey('live', x.convId, f.ymd)}`);
      assert.equal((await day.get()).data()?.sends, 0);
      assert.deepEqual((await f.db.doc(`sanad_alloc_inbox/${scopedKey('live', x.a.inboxKey!)}`).get()).data()?.sends, []);
      assert.equal((await f.sendState(x.convId)).attemptsToday, 0);
      assert.equal((await cancelAuthorisation(f.db, a.allocId, { fence: a.authFence, nowMs: f.start })).status, 'already');
      assert.equal((await day.get()).data()?.sends, 0, 'cancellation is idempotent');
      await flip(false);
      await f.run(f.start);
      assert.equal(f.sent.length, before + 1); assert.equal((await f.allocation(a.allocId)).state, 'consumed');
      assert.equal((await cancelAuthorisation(f.db, a.allocId, { fence: a.authFence, nowMs: f.start })).status, 'stale');
      assert.equal((await day.get()).data()?.sends, 1);
    }
  });
  await scenario('builders: no digest (and no preparation) while killed; the lift lets a later tick build it', async f => {
    const a = await f.offer(undefined, false);
    await f.db.doc(`sanad_alloc_runs/${f.ymd}`).set({ state: 'complete' });
    await kill(f.db, a.convId, true);
    const digests = () => runDigests({ ...f.deps, runtime }, { nowMs: f.start });
    await digests();
    assert.equal((await f.db.doc(`sanad_digests/${digestIdFor(a.convId, f.ymd)}`).get()).exists, false);
    assert.equal(f.prepared.length, 0);
    await kill(f.db, a.convId, false);
    await digests();
    assert.equal((await f.db.doc(`sanad_digests/${digestIdFor(a.convId, f.ymd)}`).get()).data()?.status, 'built');
  }, { realDigests: true });
}
main().catch(error => { console.error(error); console.error('Safety kill emulator suite failed'); process.exitCode = 1; });
