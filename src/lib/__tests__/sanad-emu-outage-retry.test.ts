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
import { runFunnelTurn } from '../sanad/funnel/runner';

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
    // Codex review 18: a card held for the morning, and they write at night. A turn that shows the card again replaces the held copy; any other turn lets it go now.
    const night = Date.UTC(2026, 11, 21, 22, 30), morning = Date.UTC(2026, 11, 22, 6, 0);
    for (const [name, said, expected] of [['again', '1', { status: 'cancelled', reason: 'superseded' }], ['asks', 'بكام', { status: 'queued', dayOnly: false, notBeforeMs: night }],
      ['marks', '؟', { status: 'queued', dayOnly: false, notBeforeMs: night }]] as const) {
      const gatewayId = `gw-night-${name}`, convId = conversationIdFor('gateway', `synthetic-night-${name}`, env);
      await db.doc(`gateway_conversations/${gatewayId}`).set({ sessionName: 'synthetic-session', sanad: { owner: 'sanad', seq: 1 } });
      await ensureConversation(db, { convId, transport: 'gateway', numberHash: numberHashFor(name, env), nowMs: night - 3_600_000,
        gateway: { conversationId: gatewayId, session: 'synthetic-session' } });
      const state = initialFunnelState({ nowMs: night - 3_600_000 });
      state.stage = 'card'; state.lastGenuineInboundMs = night - 3_600_000; state.consent = { version: 'test', atMs: night - 3_600_000, inboundId: 'consent', reply: '1' };
      state.profile = { track: 'accounting', roleIds: ['acc_general'], years: 4, facts: [], fieldWork: 'unknown', englishLevel: null, certificates: [], skills: ['excel'], gender: null, militaryStatus: null, nationality: null, summaryAr: 'محاسب عام', governorate: 'cairo', metro: 'greater_cairo', cityText: null } as never;
      state.cardQuestion = { version: 'card', atMs: night - 1_900_000, inboundId: 'retry_x', index: 0 } as never;
      await db.doc(`sanad_conversations/${convId}`).update({ state });
      const held = db.doc(`sanad_outbox/held-${name}`);
      await held.set({ convId, gatewayConversationId: gatewayId, session: 'synthetic-session', kind: 'reply', text: 'card', status: 'queued', dayOnly: true, notBeforeMs: morning, createdAtMs: night - 1_900_000 });
      const turn = await runFunnelTurn({ ...deps, nowMs: night }, { transport: 'gateway', chatKey: `synthetic-night-${name}`, numberKey: name,
        input: { kind: 'inbound', message: { id: `night_${name}`, kind: 'text', text: said, atMs: night, file: null }, adLead: false }, gateway: { gatewayConversationId: gatewayId, session: 'synthetic-session',
          workId: `work-${name}`, messageDocId: null, storedFileId: null } });
      assert.equal(turn.status, 'ok', name);
      const after = (await held.get()).data()!; for (const [key, value] of Object.entries(expected)) assert.equal(after[key], value, `${name} ${key}`);
      // Let go by «؟» and still not sent when «1» brings the card again: one copy, not two.
      if (name === 'marks') {
        await runFunnelTurn({ ...deps, nowMs: night + 400_000 }, { transport: 'gateway', chatKey: `synthetic-night-${name}`, numberKey: name,
          input: { kind: 'inbound', message: { id: 'night_after', kind: 'text', text: '1', atMs: night + 400_000, file: null }, adLead: false }, gateway: { gatewayConversationId: gatewayId, session: 'synthetic-session',
            workId: 'work-after', messageDocId: null, storedFileId: null } });
        assert.equal((await held.get()).data()!.reason, 'superseded');
      }
    }
    // Killed or disabled runtime: no query at all.
    assert.deepEqual(await runOutageRetries({ ...deps, runtime: { ...runtime, killed: true } }, { nowMs: nowMs + 120_000 }), { attempted: 0 });
    assert.equal((await future.get()).data()?.state.outageRetry.attempt, 1);
    console.log('✓ outage retry pass: bounded due query, declined retries cleared, lapsed control questions restored, others untouched');
  } finally { await deleteApp(app); }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
