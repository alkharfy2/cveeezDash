import './sanad-test-guard';
import assert from 'node:assert/strict';
import { ackStateFromIndex, appendAckHistory, isSessionInflight, markSessionInflight, mergeAckIndex,
  recordSanadAck, registerSanadMessage, mergeSanadAck, sanadAckLevel, type Ack, type AckState } from '../sanad/gateway/acks';
import { resolveGatewaySendConfig, outboxCairoDay } from '../sanad/gateway/dispatch';
import { readSanadRuntimeFresh, getSanadRuntime, resetSanadRuntimeCache } from '../sanad/config';
import type { Firestore } from 'firebase-admin/firestore';

async function main() {
  for (const [i, name] of ['ERROR', 'PENDING', 'SERVER', 'DEVICE', 'READ', 'PLAYED'].entries()) {
    assert.equal(sanadAckLevel(i - 1), i - 1); assert.equal(sanadAckLevel(undefined, name), i - 1);
  }
  for (const invalid of [null, undefined, '3', -2, 5, NaN, 1.5]) assert.equal(sanadAckLevel(invalid), null);
  assert.equal(sanadAckLevel(undefined, 'unknown'), null);
  const read: Ack = { level: 3, atMs: 30 };
  let state: AckState = mergeSanadAck({}, read);
  for (const level of [0, 1, 2, 3, -1] as const) assert.equal(mergeSanadAck(state, { level, atMs: 40 }), state);
  state = mergeSanadAck(state, { level: 4, atMs: 50 }); assert.equal(state.ack!.level, 4);
  state = mergeSanadAck({}, { level: -1, atMs: 1 }); assert.equal(state.ackError!.level, -1);
  state = mergeSanadAck(state, { level: 1, atMs: 2 }); assert.equal(state.ack!.level, 1);
  state = mergeSanadAck(state, { level: 2, atMs: 3 });
  assert.equal(mergeSanadAck(state, { level: -1, atMs: 4 }), state);
  let history: Ack[] = [];
  for (let i = 0; i < 15; i++) history = appendAckHistory(history, { level: 1, atMs: i });
  assert.equal(history.length, 8); assert.equal(history[0].atMs, 7);
  assert.equal(appendAckHistory(history, history[0]), history);
  let index = mergeAckIndex(undefined, 's', read);
  index = mergeAckIndex(index, 's', { level: 2, atMs: 50 });
  assert.equal(index.level, 3); assert.equal(index.levelAtMs, 30); assert.equal(index.history.length, 2);
  assert.deepEqual(ackStateFromIndex(index), { ack: read });
  assert.deepEqual(ackStateFromIndex(mergeAckIndex(undefined, 's', { level: -1, atMs: 1 })), { ackError: { level: -1, atMs: 1 } });
  const errorThenDelivery = mergeAckIndex(mergeAckIndex(undefined, 's', { level: -1, atMs: 1 }), 's', { level: 2, atMs: 2 });
  assert.deepEqual(ackStateFromIndex(errorThenDelivery), { ackError: { level: -1, atMs: 1 }, ack: { level: 2, atMs: 2 } });
  for (let i = 0; i < 12; i++) index = mergeAckIndex(index, 's', { level: 1, atMs: 100 + i });
  assert.equal(index.history.length, 8); assert.deepEqual(ackStateFromIndex(index), { ack: read });
  markSessionInflight('window-test', 100_000);
  assert.equal(isSessionInflight('window-test', 99_999), false);
  assert.equal(isSessionInflight('window-test', 100_000), true);
  assert.equal(isSessionInflight('window-test', 160_000), true);
  assert.equal(isSessionInflight('window-test', 160_001), false);
  assert.equal(isSessionInflight('never-seen', 100_000), false);
  assert.deepEqual(resolveGatewaySendConfig({ replyDailyCap: 999, proactiveSubCap: 99, minGapMs: -1, proactivePerCustomerPerDay: 'bad' }),
    { replyDailyCap: 300, proactiveSubCap: 30, minGapMs: 4000, proactivePerCustomerPerDay: 2 });
  const line99 = 'gw_cveeez_9b887060';
  assert.deepEqual(resolveGatewaySendConfig({}, line99), { ...resolveGatewaySendConfig(), replyDailyCap: 600 });
  assert.equal(resolveGatewaySendConfig({ replyDailyCap: 999 }, line99).replyDailyCap, 600);
  assert.equal(resolveGatewaySendConfig({ replyDailyCap: 0 }, line99).replyDailyCap, 0);
  assert.equal(resolveGatewaySendConfig({ replyDailyCap: 'bad' }, line99).replyDailyCap, 300);
  assert.equal(resolveGatewaySendConfig({}, '99').replyDailyCap, 300);
  assert.equal(outboxCairoDay(Date.parse('2026-11-22T22:30:00Z')), '2026-11-23');
  // A fake document proves fresh reads never consume or populate getSanadRuntime's cache.
  let reads = 0, killed = false;
  const db = { doc: () => ({ get: async () => { reads++; return { exists: true, data: () => ({ dryRun: false, killed }) }; } }) } as unknown as Firestore;
  const env = { SANAD_ENABLED: 'true', NODE_ENV: 'production', SANAD_DRY_RUN: 'false' };
  resetSanadRuntimeCache();
  assert.equal((await readSanadRuntimeFresh(env, db)).dryRun, false);
  killed = true; assert.equal((await readSanadRuntimeFresh(env, db)).enabled, false); assert.equal(reads, 2);
  assert.equal((await readSanadRuntimeFresh({ SANAD_ENABLED: 'false' }, db)).enabled, false); assert.equal(reads, 2);
  const broken = { doc: () => ({ get: async () => { throw new Error('fake offline'); } }) } as unknown as Firestore;
  assert.deepEqual(await readSanadRuntimeFresh(env, broken), { enabled: false, killed: true, dryRun: true });
  assert.equal((await getSanadRuntime({})).enabled, false);
  // Repeated unknown acks use a bounded negative cache; registration and inflight bypass it.
  let ackReads = 0;
  const ackDb = { collection: () => ({ doc: () => ({ get: async () => {
    ackReads++; return { exists: false };
  } }) }) } as unknown as Firestore;
  let ackClock = 200_000;
  const ackDeps = { db: ackDb, env: { SANAD_ID_PEPPER: 'ack-test-pepper-'.repeat(4) }, now: () => ackClock };
  const unknown = { session: 'unknown-ack-session', providerMessageId: 'unknown', level: 2 as const, atMs: 200_000 };
  await recordSanadAck(ackDeps, unknown); await recordSanadAck(ackDeps, unknown);
  assert.equal(ackReads, 1, 'repeated unknown acknowledgements avoid repeated reads');
  registerSanadMessage(unknown.session, unknown.providerMessageId, ackDeps.env);
  await recordSanadAck(ackDeps, unknown); assert.equal(ackReads, 2, 'registration invalidates a cached miss');
  ackClock += 30_001;
  await recordSanadAck(ackDeps, unknown); assert.equal(ackReads, 3, 'expired misses repeat the database lookup');
  markSessionInflight(unknown.session, ackClock);
  const inflightDb = { ...ackDb, runTransaction: async () => undefined } as unknown as Firestore;
  await recordSanadAck({ ...ackDeps, db: inflightDb }, unknown);
  assert.equal(ackReads, 4, 'inflight sessions bypass negative cache');
  console.log('Passed ack mapping, forward merge, bounded history, in-flight window, fresh runtime and send config');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
