import './sanad-test-guard';
import { previewAccountingCases } from './sanad-stage5b-preview-cases';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { claimExtractionAttempt, releaseExtractionAttempt, previewAvailability, markPreviewUsed, SANAD_PREVIEWS_COLLECTION } from '../sanad/funnel/preview-claim';
import { sanadLog } from '../sanad/redact';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    sanadLog.info('test', 'skipped: FIRESTORE_EMULATOR_HOST not set (run npm run test:emu)');
    return;
  }
  const app = initializeApp({ projectId: 'demo-sanad' }, `sanad-emu-preview-${Date.now()}`);
  const db = getFirestore(app);
  const hash = (value: string) => createHash('sha256').update(`${app.name}-${value}`).digest('hex');
  const numberHash = hash('number');
  const convA = hash('convA'); const convB = hash('convB'); const nowMs = Date.parse('2026-11-22');
  const refs = [numberHash, hash('replacement'), hash('independent')].map((id) => db.collection(SANAD_PREVIEWS_COLLECTION).doc(id));
  try {
    await previewAccountingCases(db);
    for (const bad of ['', 'short', '../bad', 'a'.repeat(129)]) {
      await assert.rejects(previewAvailability(db, { numberHash: bad, convId: convA }), /Invalid/);
      await assert.rejects(claimExtractionAttempt(db, { numberHash, convId: bad, replacement: false, nowMs }), /Invalid/);
    }
    assert.equal(await previewAvailability(db, { numberHash, convId: convA }), 'available');
    const results = await Promise.all(Array.from({ length: 20 }, async (_, i) => {
      const convId = i % 2 ? convA : convB;
      return { convId, result: await claimExtractionAttempt(db, { numberHash, convId, replacement: false, nowMs }) };
    }));
    const successes = results.filter((r) => r.result.ok);
    assert.ok(successes.length > 0 && successes.length <= 2);
    assert.equal(new Set(successes.map((r) => r.convId)).size, 1);
    const owner = successes[0].convId;
    const other = owner === convA ? convB : convA;
    const data = (await refs[0].get()).data()!;
    assert.equal(data.convId, owner); assert.ok(data.attempts <= 2); assert.equal(data.attempts, successes.length);
    assert.equal(data.replacements, 0); assert.deepEqual(data.vacancyIds, []); assert.equal(data.claimedAtMs, nowMs);
    assert.equal(await previewAvailability(db, { numberHash, convId: owner }), 'mine');
    assert.equal(await previewAvailability(db, { numberHash, convId: other }), 'used');
    await releaseExtractionAttempt(db, { numberHash, convId: other, replacement: false, nowMs });
    assert.equal((await refs[0].get()).data()!.attempts, data.attempts);
    await releaseExtractionAttempt(db, { numberHash, convId: owner, replacement: false, nowMs });
    assert.deepEqual(await claimExtractionAttempt(db, { numberHash, convId: owner, replacement: false, nowMs }), { ok: true });
    assert.equal(await markPreviewUsed(db, { numberHash, convId: other, status: 'shown', vacancyIds: [], nowMs }), false);
    assert.equal(await markPreviewUsed(db, { numberHash, convId: owner, status: 'shown', vacancyIds: ['v1', 'v2', 'v3', 'v4'], nowMs: nowMs + 1 }), true);
    assert.deepEqual((await refs[0].get()).data()!.vacancyIds, ['v1', 'v2', 'v3']);
    assert.equal((await refs[0].get()).data()!.shownAtMs, nowMs + 1);
    for (const convId of [convA, convB]) {
      assert.deepEqual(await claimExtractionAttempt(db, { numberHash, convId, replacement: false, nowMs }), { ok: false, reason: 'used' });
      assert.equal(await previewAvailability(db, { numberHash, convId }), 'used');
    }
    const replacement = { numberHash: refs[1].id, convId: convA, replacement: true, nowMs };
    assert.deepEqual(await claimExtractionAttempt(db, replacement), { ok: true });
    assert.deepEqual(await claimExtractionAttempt(db, replacement), { ok: false, reason: 'replacements' });
    await releaseExtractionAttempt(db, replacement); await releaseExtractionAttempt(db, replacement);
    assert.equal((await refs[1].get()).data()!.attempts, 0); assert.equal((await refs[1].get()).data()!.replacements, 0);
    assert.deepEqual(await claimExtractionAttempt(db, replacement), { ok: true });
    // B3: a 'none' preview must NOT burn the number's free preview — the claim stays open ('mine'),
    // only the replacement budget still applies, and a later 'shown' preview can still consume it.
    assert.equal(await markPreviewUsed(db, { ...replacement, status: 'none', vacancyIds: [] }), true);
    assert.equal((await refs[1].get()).data()!.status, 'claimed');
    assert.equal(await previewAvailability(db, replacement), 'mine');
    assert.deepEqual(await claimExtractionAttempt(db, replacement), { ok: false, reason: 'replacements' });
    assert.equal(await markPreviewUsed(db, { ...replacement, status: 'shown', vacancyIds: ['v9'] }), true);
    assert.deepEqual(await claimExtractionAttempt(db, replacement), { ok: false, reason: 'used' });
    const independent = { ...replacement, numberHash: refs[2].id, convId: convB, replacement: false };
    assert.equal(await previewAvailability(db, independent), 'available');
    assert.deepEqual(await claimExtractionAttempt(db, independent), { ok: true });
    sanadLog.info('test', 'emulator preview claim concurrency, limits, release and consumption passed');
  } finally {
    await Promise.all(refs.map((ref) => ref.delete()));
    await deleteApp(app);
  }
}
main().catch((error) => { sanadLog.error('test', 'emulator preview claims failed', error); process.exitCode = 1; });
