import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { claimExtractionAttempt, markPreviewUsed, previewAvailability, releaseExtractionAttempt } from '../sanad/funnel/preview-claim';
import { sanadLog } from '../sanad/redact';

// Unit-level proof for audit B3 without the emulator: a 'none' preview must not burn the
// number's single free preview; only a 'shown' preview consumes it.
type DocData = Record<string, unknown>;
function fakeDb() {
  const docs = new Map<string, DocData>();
  const snapOf = (ref: { path: string }) => ({
    exists: docs.has(ref.path),
    data: () => docs.get(ref.path),
  });
  const refFor = (id: string) => {
    const ref = { id, path: `sanad_previews/${id}`, get: async () => snapOf(ref) };
    return ref;
  };
  const db = {
    collection: (_name: string) => ({ doc: (id: string) => refFor(id) }),
    runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
      get: async (ref: { path: string }) => snapOf(ref),
      create: (ref: { path: string }, data: DocData) => { docs.set(ref.path, structuredClone(data)); },
      update: (ref: { path: string }, data: DocData) => { docs.set(ref.path, { ...docs.get(ref.path), ...structuredClone(data) }); },
    }),
  };
  return { db: db as unknown as Firestore, docs };
}

async function main() {
  const { db, docs } = fakeDb();
  const numberHash = 'a'.repeat(64); const convId = 'b'.repeat(64); const otherConv = 'c'.repeat(64);
  const nowMs = Date.parse('2026-12-05T00:00:00Z');
  const id = { numberHash, convId };
  assert.equal(await previewAvailability(db, id), 'available');
  assert.deepEqual(await claimExtractionAttempt(db, { ...id, replacement: false, nowMs }), { ok: true });
  // A preview that finds nothing: recorded, but the claim stays open.
  assert.equal(await markPreviewUsed(db, { ...id, status: 'none', vacancyIds: [], nowMs: nowMs + 1 }), true);
  const afterNone = docs.get(`sanad_previews/${numberHash}`)!;
  assert.equal(afterNone.status, 'claimed', "a 'none' preview must not consume the claim");
  assert.equal(afterNone.noneCount, 1);
  assert.equal(afterNone.lastNoneAtMs, nowMs + 1);
  assert.equal(await previewAvailability(db, id), 'mine');
  assert.equal(await previewAvailability(db, { numberHash, convId: otherConv }), 'used');
  // A second 'none' still does not burn it.
  assert.equal(await markPreviewUsed(db, { ...id, status: 'none', vacancyIds: [], nowMs: nowMs + 2 }), true);
  assert.equal(docs.get(`sanad_previews/${numberHash}`)!.noneCount, 2);
  // Only 'shown' consumes the preview, permanently.
  assert.equal(await markPreviewUsed(db, { ...id, status: 'shown', vacancyIds: ['v1', 'v2', 'v3'], nowMs: nowMs + 3 }), true);
  assert.equal(docs.get(`sanad_previews/${numberHash}`)!.status, 'shown');
  assert.equal(await previewAvailability(db, id), 'used');
  assert.deepEqual(await claimExtractionAttempt(db, { ...id, replacement: false, nowMs }), { ok: false, reason: 'used' });
  // Another conversation can never mark this number's preview.
  assert.equal(await markPreviewUsed(db, { numberHash, convId: otherConv, status: 'shown', vacancyIds: [], nowMs }), false);
  // Release still behaves on a fresh claim.
  const n2 = 'd'.repeat(64);
  assert.deepEqual(await claimExtractionAttempt(db, { numberHash: n2, convId, replacement: false, nowMs }), { ok: true });
  await releaseExtractionAttempt(db, { numberHash: n2, convId, replacement: false, nowMs });
  assert.equal(docs.get(`sanad_previews/${n2}`)!.attempts, 0);
  sanadLog.info('test', 'preview-claim unit: none does not burn the free preview, shown does');
}
main().catch((error) => { sanadLog.error('test', 'preview-claim unit suite failed', error); process.exitCode = 1; });
