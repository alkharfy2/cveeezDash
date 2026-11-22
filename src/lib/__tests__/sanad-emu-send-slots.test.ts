import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import type { GatewaySendKind } from '../gateway/gateway-autosend';

const NOW = Date.parse('2026-11-22T21:59:00Z'); // 23:59 Cairo (UTC+2)
const SIX_HOURS = 6 * 60 * 60 * 1000;

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    console.log('Skipped send-slot emulator suite: FIRESTORE_EMULATOR_HOST not set'); return;
  }
  // getDb() reuses the first app; getAdminDb() uses the DEFAULT app. Bind both before import.
  const app = initializeApp({ projectId: 'demo-sanad' });
  const db = getFirestore(app);
  // Use the instance once so getDb()'s later `settings({ preferRest: true })` is a no-op: the REST transport
  // asks for Google credentials even against the emulator.
  await db.doc('sanad_test/warmup').get();
  const {
    claimNumberSendSlot, recordGatewayAutoSend, recordGatewayAutoSendFailure, dayKey,
    LIMITS_COLLECTION, HEALTH_COLLECTION, HEALTH_EVENTS_COLLECTION,
  } = await import('../gateway/gateway-autosend');
  const prefix = `send-slots-${randomUUID()}`;
  const sessions = ['race', 'halt', 'legacy', 'failures'].map(s => `${prefix}-${s}`);
  const [race, halt, legacy, failures] = sessions;
  const dayRef = (session: string, nowMs = NOW) => db.collection(LIMITS_COLLECTION).doc(`${session}_${dayKey(new Date(nowMs))}`);
  const healthRef = (session: string) => db.collection(HEALTH_COLLECTION).doc(session);
  const claim = (session: string, nowMs: number, kind: GatewaySendKind = 'ai') =>
    claimNumberSendSlot({ session, nowMs, kind, dailyCap: 80, minGapMs: 0 });
  let passed = 0;
  async function test(name: string, fn: () => Promise<void>) {
    await fn(); passed++; console.log(`  ✓ ${name}`);
  }
  try {
    await test('40 concurrent mixed claims obey total, proactive and reply caps exactly', async () => {
      // Only 7 ordinary claims: the proactive sub-cap must supply the remaining 3 total slots,
      // regardless of scheduling. 10 replies compete separately for 5 reply slots.
      const kinds: GatewaySendKind[] = [
        'ai', 'ai', 'campaign', 'campaign', 'followup', 'followup', 'followup',
        ...Array<GatewaySendKind>(23).fill('sanad_proactive'), ...Array<GatewaySendKind>(10).fill('sanad_reply'),
      ];
      const claimAt = (i: number) => claimNumberSendSlot({
        session: race, kind: kinds[i], dailyCap: kinds[i] === 'sanad_reply' ? 5 : 10, subCap: 3,
        minGapMs: 0, conversationId: `race.chat.${i}`, conversationCooldownMs: 45_000, nowMs: NOW,
      });
      const decisions = await Promise.all(kinds.map((_, i) => claimAt(i)));
      // A contended claim fails CLOSED (the emulator's lock timeout under a 40-way burst): it is denied, never
      // allowed. Re-run those one at a time, as the caller's next attempt would, so the exact caps are still proven.
      for (let i = 0; i < kinds.length; i++) if (decisions[i].reason === 'limit_check_error') decisions[i] = await claimAt(i);
      assert.equal(decisions.some(d => d.reason === 'limit_check_error'), false);
      const allowedKinds = kinds.filter((_, i) => decisions[i].allowed);
      assert.equal(allowedKinds.length, 15);
      assert.equal(allowedKinds.filter(k => k === 'sanad_reply').length, 5);
      assert.equal(allowedKinds.filter(k => k === 'sanad_proactive').length, 3);
      const day = (await dayRef(race).get()).data()!;
      assert.equal(day.count, allowedKinds.filter(k => k !== 'sanad_reply').length);
      for (const kind of new Set(kinds)) assert.equal(day[`${kind}Count`], allowedKinds.filter(k => k === kind).length);
      assert.equal(day.lastSendAt, NOW);
      assert.equal(day.updatedAt.toMillis(), NOW);
      assert.equal(Object.keys(day.lastByConversation).length, 15, 'nested merge preserves all winning conversation entries');
      assert.equal(Object.keys(day).some(k => k.startsWith('lastByConversation.')), false);
      for (let i = 0; i < kinds.length; i++) {
        assert.equal(day.lastByConversation[`race.chat.${i}`], decisions[i].allowed ? NOW : undefined);
      }
      assert.equal(day.consecutiveFailures, undefined);
      assert.equal(day.haltedUntil, undefined);
    });

    await test('halt started at 23:59 Cairo survives the new day and expires exactly after six hours', async () => {
      await recordGatewayAutoSendFailure(halt, 'ai', { nowMs: NOW - 2 });
      await recordGatewayAutoSendFailure(halt, 'campaign', { nowMs: NOW - 1 });
      await recordGatewayAutoSendFailure(halt, 'sanad_proactive', { nowMs: NOW });
      const nextDay = NOW + 120_000; // 00:01 Cairo
      assert.notEqual(dayKey(new Date(NOW)), dayKey(new Date(nextDay)));
      assert.equal((await dayRef(halt, nextDay).get()).exists, false);
      for (const kind of ['ai', 'campaign', 'followup', 'sanad_proactive', 'sanad_reply'] as const) {
        assert.deepEqual(await claim(halt, nextDay, kind), { allowed: false, reason: 'number_halted_after_failures' });
      }
      assert.equal((await dayRef(halt, nextDay).get()).exists, false, 'denials never create a day doc');
      assert.equal((await claim(halt, NOW + SIX_HOURS - 1)).allowed, false);
      assert.equal((await claim(halt, NOW + SIX_HOURS)).allowed, true);
      const health = (await healthRef(halt).get()).data()!;
      assert.equal(health.consecutiveFailures, 3);
      assert.equal(health.haltedUntilMs, NOW + SIX_HOURS);
      assert.equal(health.haltedAtMs, NOW);
      assert.equal(health.haltedByKind, 'sanad_proactive');
      assert.equal((await dayRef(halt).get()).exists, false, 'failure tracking never creates daily counters');
    });

    await test('success resets failures without lifting halt; failures during halt do not extend it', async () => {
      await recordGatewayAutoSend(halt, undefined, { nowMs: NOW + 1000 });
      let health = (await healthRef(halt).get()).data()!;
      assert.equal(health.consecutiveFailures, 0);
      assert.equal(health.lastSuccessAtMs, NOW + 1000);
      assert.equal(health.updatedAt.toMillis(), NOW + 1000);
      assert.equal(health.haltedUntilMs, NOW + SIX_HOURS);
      assert.equal((await claim(halt, NOW + 120_000)).allowed, false);
      for (let i = 1; i <= 3; i++) await recordGatewayAutoSendFailure(halt, 'sanad_reply', { nowMs: NOW + 1000 + i });
      health = (await healthRef(halt).get()).data()!;
      assert.equal(health.consecutiveFailures, 3);
      assert.equal(health.lastFailureKind, 'sanad_reply');
      assert.equal(health.haltedUntilMs, NOW + SIX_HOURS);
      assert.equal(health.haltedAtMs, NOW);
      assert.equal(health.haltedByKind, 'sanad_proactive');
      assert.equal((await claim(halt, NOW + SIX_HOURS)).allowed, true);
    });

    await test('every failure appends an attributed event; only the halt starter has type halt', async () => {
      const events = (await db.collection(HEALTH_EVENTS_COLLECTION).where('session', '==', halt).get())
        .docs.map(d => d.data()).sort((a, b) => a.atMs - b.atMs);
      assert.equal(events.length, 6);
      assert.deepEqual(events[0], { session: halt, type: 'failure', kind: 'ai', consecutiveFailures: 1, haltedUntilMs: null, atMs: NOW - 2 });
      assert.equal(events[1].kind, 'campaign');
      assert.deepEqual(events[2], { session: halt, type: 'halt', kind: 'sanad_proactive', consecutiveFailures: 3, haltedUntilMs: NOW + SIX_HOURS, atMs: NOW });
      assert.equal(events.filter(e => e.type === 'halt').length, 1);
      assert.ok(events.slice(3).every(e => e.type === 'failure' && e.kind === 'sanad_reply' && e.haltedUntilMs === NOW + SIX_HOURS));
    });

    await test('concurrent failures cannot lose increments or append duplicate halt starters', async () => {
      await Promise.all(Array.from({ length: 5 }, () => recordGatewayAutoSendFailure(failures, 'followup', { nowMs: NOW })));
      assert.equal((await healthRef(failures).get()).data()?.consecutiveFailures, 5);
      const events = await db.collection(HEALTH_EVENTS_COLLECTION).where('session', '==', failures).get();
      assert.equal(events.size, 5);
      assert.equal(events.docs.filter(d => d.data().type === 'halt').length, 1);
      assert.ok(events.docs.every(d => d.data().kind === 'followup'));
      await recordGatewayAutoSendFailure(failures, undefined, { nowMs: NOW + SIX_HOURS });
      assert.equal((await healthRef(failures).get()).data()?.haltedByKind, 'manual', 'optional kind has a safe attribution');
      assert.equal((await healthRef(failures).get()).data()?.haltedUntilMs, NOW + 2 * SIX_HOURS);
    });

    await test('legacy haltedUntil in the day doc is honored alongside stable health', async () => {
      await dayRef(legacy).set({ session: legacy, count: 0, haltedUntil: Timestamp.fromMillis(NOW + 1000) });
      await healthRef(legacy).set({ haltedUntilMs: NOW - 1 });
      assert.deepEqual(await claim(legacy, NOW), { allowed: false, reason: 'number_halted_after_failures' });
      assert.equal((await claim(legacy, NOW + 1000)).allowed, true);
      await healthRef(legacy).set({ haltedUntilMs: NOW + 2000 }, { merge: true });
      assert.equal((await claim(legacy, NOW + 1001)).reason, 'number_halted_after_failures');
    });
    console.log(`\n${passed} passed, 0 failed\n`);
  } finally {
    // Delete only this suite's randomized sessions; other emulator suites may share demo-sanad.
    for (const session of sessions) {
      const days = await db.collection(LIMITS_COLLECTION).where('session', '==', session).get();
      const events = await db.collection(HEALTH_EVENTS_COLLECTION).where('session', '==', session).get();
      const batch = db.batch();
      for (const doc of [...days.docs, ...events.docs]) batch.delete(doc.ref);
      batch.delete(healthRef(session));
      await batch.commit();
    }
    await deleteApp(app);
  }
}
main().catch(error => { console.error('Send-slot emulator suite failed', error); process.exitCode = 1; });
