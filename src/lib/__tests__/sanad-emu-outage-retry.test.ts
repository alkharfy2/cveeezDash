import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { initialFunnelState } from '../sanad/funnel/engine';
import { ensureConversation } from '../sanad/funnel/store';
import { conversationIdFor, numberHashFor } from '../sanad/funnel/ids';
import { runOutageRetries } from '../sanad/funnel/outage-retry';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import type { FunnelState } from '../sanad/funnel/types';

// Owner 5-أ (Dec 21): the gateway tick's outage-retry pass. Engine behaviour is unit-tested in sanad-funnel-master;
// this suite proves the bounded query, the runner wiring and that a retry the engine declines is cleared (never stuck).
const nowMs = Date.UTC(2026, 11, 21, 18, 0);
const runtime = { enabled: true, killed: false, dryRun: false };
const env = { NODE_ENV: 'production' as const, SANAD_ENABLED: 'true', SANAD_DRY_RUN: 'false',
  SANAD_ID_PEPPER: 'synthetic-outage-pepper-'.repeat(3) };
let serial = 0;
async function customer(db: Firestore, patch: (s: FunnelState) => void) {
  const chatKey = `synthetic-outage-${++serial}`;
  const convId = conversationIdFor('sim', chatKey, env);
  await ensureConversation(db, { convId, transport: 'sim', numberHash: numberHashFor(chatKey, env), nowMs: nowMs - 1000,
    synthetic: true, sim: { staffUid: 'synthetic-staff', label: chatKey } });
  const state = initialFunnelState({ nowMs: nowMs - 1000, synthetic: true });
  state.stage = 'cv_review';
  state.consent = { version: 'test', atMs: nowMs - 1000, inboundId: 'consent', reply: '1' };
  state.paid = { activationId: 'synthetic-paid', atMs: nowMs - 1000, by: 'staff' };
  state.master = { status: 'failed', hash: null, version: null, editRounds: 0, failures: 0 };
  patch(state);
  const ref = db.doc(`sanad_conversations/${convId}`);
  await ref.update({ state });
  return ref;
}
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped outage retry emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  const id = `demo-outage-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId: id }, id);
  try {
    const db = getFirestore(app), deps = { db, blobStore: memoryBlobStore(), env, runtime };
    await db.doc('sanad_config/runtime').set({ dryRun: false, killed: false });
    // Due but no longer runnable (staff took the chat): the engine clears it, so it never blocks the page.
    const held = await customer(db, s => { s.owner = 'human'; s.outageRetry = { kind: 'master', attempt: 1, dueAtMs: nowMs - 1 }; });
    const future = await customer(db, s => { s.outageRetry = { kind: 'master', attempt: 1, dueAtMs: nowMs + 60_000 }; });
    const none = await customer(db, () => {});
    // Audit Dec 21: a STOP/erasure question unanswered for 24 h is lapsed by the same pass (daily lists resume).
    const lapsed = await customer(db, s => { s.stage = 'confirming_control';
      s.pendingControl = { kind: 'erasure', inboundId: 'q', atMs: nowMs - 25 * 3_600_000, resumeStage: 'cv_review' }; });
    const fresh = await customer(db, s => { s.stage = 'confirming_control';
      s.pendingControl = { kind: 'stop', inboundId: 'q2', atMs: nowMs - 3_600_000, resumeStage: 'cv_review' }; });
    const before = (await none.get()).data()?.updatedAtMs;
    assert.deepEqual(await runOutageRetries(deps, { nowMs, budgetMs: 10_000 }), { attempted: 2 });
    const lapsedState = (await lapsed.get()).data()?.state;
    assert.equal(lapsedState.stage, 'cv_review'); assert.equal(lapsedState.pendingControl, null);
    assert.equal((await fresh.get()).data()?.state.stage, 'confirming_control');
    assert.equal((await held.get()).data()?.state.outageRetry, null);
    assert.equal((await future.get()).data()?.state.outageRetry.dueAtMs, nowMs + 60_000);
    assert.equal((await none.get()).data()?.updatedAtMs, before);
    // Nothing due any more: the next tick reads an empty page.
    assert.deepEqual(await runOutageRetries(deps, { nowMs: nowMs + 1, budgetMs: 10_000 }), { attempted: 0 });
    // Codex review 17: «امسح بياناتي» is saved at the gateway and not processed yet. The due retry sends nothing of theirs to a model and ends.
    for (const [name, sanad, tries] of [['erasure', { owner: 'sanad', seq: 1, erasureRequestedAtMs: nowMs - 500, erasureInboundAtMs: nowMs - 600 }, false],
      ['stop', { owner: 'sanad', seq: 1, stopRequestedAtMs: nowMs - 500 }, false], ['none', { owner: 'sanad', seq: 1 }, true]] as const) {
      const gatewayId = `gw-${name}`, convId = conversationIdFor('gateway', `synthetic-${name}`, env);
      await db.doc(`gateway_conversations/${gatewayId}`).set({ sessionName: 'synthetic-session', sanad });
      await ensureConversation(db, { convId, transport: 'gateway', numberHash: numberHashFor(name, env), nowMs: nowMs - 1000,
        gateway: { conversationId: gatewayId, session: 'synthetic-session' } });
      const state = initialFunnelState({ nowMs: nowMs - 1000 });
      state.stage = 'collecting'; state.lastGenuineInboundMs = nowMs - 1000; state.consent = { version: 'test', atMs: nowMs - 1000, inboundId: 'consent', reply: '1' };
      state.cvParts = [{ kind: 'text', text: 'بشتغل في مكان كبير بقالي فترة وعايز حاجة أحسن من كده', fileId: null, mimeType: null, bytes: 1, pages: null, inboundId: 'cv', atMs: nowMs - 1000 } as never];
      state.outageRetry = { kind: 'extraction', attempt: 1, dueAtMs: nowMs - 1 };
      await db.doc(`sanad_conversations/${convId}`).update({ state });
      await runOutageRetries(deps, { nowMs: nowMs + 1000, budgetMs: 10_000 });
      const after = (await db.doc(`sanad_conversations/${convId}`).get()).data()!.state;
      assert.equal(!!after.outageRetry, tries, name); if (tries) assert.equal(after.outageRetry.attempt, 2, name);
    }
    // Killed or disabled runtime: no query at all.
    assert.deepEqual(await runOutageRetries({ ...deps, runtime: { ...runtime, killed: true } }, { nowMs: nowMs + 120_000 }), { attempted: 0 });
    assert.equal((await future.get()).data()?.state.outageRetry.attempt, 1);
    console.log('✓ outage retry pass: bounded due query, declined retries cleared, lapsed control questions restored, others untouched');
  } finally { await deleteApp(app); }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
