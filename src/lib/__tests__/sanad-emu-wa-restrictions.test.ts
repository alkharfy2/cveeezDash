import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { dailyFixture, env, session } from './sanad-daily-fixtures';
import { dispatchSanadOutbox, type DispatchDeps, type SanadOutboxEntry } from '../sanad/gateway/dispatch';
import type { RestrictionHold } from '../sanad/gateway/restrictions';
import { persistReachoutTimelock } from '../gateway/waha-timelock';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped WA restrictions: emulator not set'); return; }
  const projectId = `demo-wa-hold-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId), db = getFirestore(app);
  try {
    const f = await dailyFixture(db), a = await f.customer(), b = await f.customer();
    let clock = f.start, posts = 0, failures = 0, alertCount = 0;
    let rejection: Error | null = Object.assign(new Error('capped'), { status: 422, providerCode: 475 });
    let whileSending: (() => Promise<void>) | undefined;
    const alerts: string[] = [];
    const deps: DispatchDeps = { ...f.dispatch(), env: { ...env, SANAD_LIVE_DELIVERY: 'true' }, now: () => clock,
      runtimeFresh: async () => ({ enabled: true, killed: false, dryRun: false }),
      claimSlot: async () => ({ allowed: true, reason: 'ok' }), recordFailure: async () => { failures++; },
      alertOwner: async text => { alertCount++; alerts.push(text); return { ok: true }; },
      adminIds: async () => [], bell: async () => {}, push: async () => {},
      send: async (_s, _a, _t, guard) => {
        if (!await guard()) return { aborted: true };
        posts++; if (whileSending) await whileSending(); if (rejection) throw rejection; return `wa-${posts}`;
      } };
    let serial = 0;
    const queue = async (c: typeof a, kind: 'reply' | 'proactive', index = 0) => {
      const ref = db.collection('sanad_outbox').doc(`hold-${++serial}`);
      const entry: SanadOutboxEntry = { id: ref.id, convId: c.convId, gatewayConversationId: c.gatewayId, session, kind,
        text: `Synthetic message ${serial}`, ownerSeq: 1, // Its own words: the same words twice are sent once (#174).
        createdAtMs: clock - 1000 + index, triggerAtMs: clock - 1000,
        turnKey: ref.id, index, notBeforeMs: clock - 1000, attempts: 0, lease: null, status: 'queued' };
      await ref.set(entry); return ref;
    };
    const run = (c: typeof a) => dispatchSanadOutbox(deps, { gatewayConversationId: c.gatewayId });
    const sessionRef = db.doc(`gateway_sessions/${session}`);
    const hold = async () => (await sessionRef.get()).data()!.sanadRestriction as RestrictionHold;
    const first = await queue(a, 'proactive'), rest = await queue(b, 'proactive');
    let result = await run(a);
    assert.deepEqual([result.failed, result.held, failures, posts, alertCount], [0, 1, 0, 1, 1]);
    assert.equal((await first.get()).data()!.reason, 'message_capped');
    assert.equal((await first.get()).data()!.status, 'queued');
    assert.equal((await hold()).endsAtMs, clock + 6 * 60 * 60_000);
    assert(alerts[0].includes('475')); assert(alerts[0].includes('no restart, logout or re-pair'));
    rejection = null;
    await run(a); await run(b); assert.equal(posts, 1); assert.equal(alertCount, 1, 'one alert per hold');
    // Shared /me polling still halts moderators' traffic. Provenance lets Sanad keep replies eligible
    // while retaining the SAME reply cap/min-gap transaction and every independent health halt.
    await persistReachoutTimelock(db, session, { isActive: true, endsAtMs: (await hold()).endsAtMs }, clock);
    // Same conversation: a held proactive sibling must not head-of-line block a new inbound reply.
    const reply = await queue(a, 'reply', 1); await run(a);
    assert.equal((await reply.get()).data()!.status, 'sent'); assert.equal(posts, 2);
    assert.equal((await hold()).active, true, 'a conversation reply does not lift the proactive breaker');
    clock = (await hold()).endsAtMs;
    whileSending = async () => {
      // Another dispatcher sees the durable probe fence and cannot release the rest before acceptance.
      const nested = await run(b); assert.equal(nested.sent, 0); assert.equal(posts, 3);
    };
    await run(a); whileSending = undefined;
    assert.equal((await first.get()).data()!.status, 'sent');
    assert.equal((await hold()).active, false); assert.equal(alertCount, 2, 'one recovery alert');
    await run(b); assert.equal((await rest.get()).data()!.status, 'sent'); assert.equal(posts, 4);
    assert.equal(alertCount, 2); assert.equal(failures, 0);
    // A rejected reply queues under the same breaker; a 5xx is never replayed.
    const rejectedReply = await queue(a, 'reply');
    rejection = Object.assign(new Error('restricted'), { status: 475, providerCode: 475 }); await run(a);
    assert.equal((await rejectedReply.get()).data()!.restrictionQueued, true);
    assert.equal((await hold()).defaultMs, 12 * 60 * 60_000);
    rejection = null; const afterRejection = posts; await run(a); assert.equal(posts, afterRejection);
    clock = (await hold()).endsAtMs;
    rejection = Object.assign(new Error('ambiguous'), { status: 500, providerCode: 475 }); await run(a);
    assert.equal((await rejectedReply.get()).data()!.status, 'needs_review'); assert.equal(failures, 0);
    const ambiguousPosts = posts; rejection = null; await run(a); assert.equal(posts, ambiguousPosts);
    await (await import('./gateway-enforcement-cases')).gatewayEnforcementCases(db);
    console.log('Passed WA 475 breaker, replies, concurrent probe and alerts');
  } finally { await db.terminate(); await deleteApp(app); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
