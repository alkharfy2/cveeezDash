/**
 * Opt-in real-emulator reproducer (65s idle; not part of ordinary suite discovery):
 *   npx tsx src/lib/__tests__/fixtures/firestore-idle-expiry.ts raw
 *   npx tsx src/lib/__tests__/fixtures/firestore-idle-expiry.ts fixed
 * Run under emulators:exec, or set FIRESTORE_EMULATOR_HOST to a loopback emulator.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

async function main() {
  const mode = process.argv[2];
  assert(mode === 'raw' || mode === 'fixed', 'choose raw or fixed');
  assert(process.env.FIRESTORE_EMULATOR_HOST, 'requires the Firestore emulator');
  // Capture the SDK method before the guard installs compatibility. No client or
  // network operation is created until AFTER the full network guard is installed.
  const { Firestore } = await import('@google-cloud/firestore');
  const raw = Firestore.prototype.runTransaction;
  await import('../sanad-test-guard');
  const db = new Firestore({ projectId: `demo-idle-${randomUUID().slice(0, 8)}` });
  const run = mode === 'raw' ? raw : Firestore.prototype.runTransaction;
  const attempts = [0, 0, 0], started = Date.now();
  try {
    const results = await Promise.allSettled(attempts.map((_, i) => run.call(db, async tx => {
      // Independent collections keep unrelated contention out of this expiry probe.
      const collection = db.collection(`idle-${i}`);
      await tx.get(collection.doc('result'));
      if (++attempts[i] === 1) await new Promise(resolve => setTimeout(resolve, 65_000));
      await tx.get(collection);
      tx.set(collection.doc('result'), { done: true });
    })));
    if (mode === 'raw') {
      for (const result of results) {
        assert(result.status === 'rejected');
        assert.equal(result.reason.code, 3);
        assert.equal(result.reason.details, 'Transaction is invalid or closed.');
      }
      assert.deepEqual(attempts, [1, 1, 1]);
    } else {
      for (const result of results) assert.equal(result.status, 'fulfilled');
      assert.deepEqual(attempts, [2, 2, 2]);
      for (let i = 0; i < attempts.length; i++) assert.equal((await db.doc(`idle-${i}/result`).get()).data()?.done, true);
    }
    console.log(JSON.stringify({ mode, elapsedMs: Date.now() - started, attempts,
      failed: results.filter(result => result.status === 'rejected').length, total: results.length }));
  } finally {
    await db.terminate();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
