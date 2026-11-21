import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { sanadLog } from '../sanad/redact';
import { memoryBlobStore, type SanadBlobStore } from '../sanad/storage/blob-store';
import { MAX_FILE_BYTES, purgeFile, readFileForSubject, revokeFile, revokeSubjectFiles, storeFile } from '../sanad/storage/files';
import { mintFileToken } from '../sanad/storage/links';
import { handleSanadFileRequest } from '../sanad/storage/serve';

// L2: only the demo Firestore emulator is allowed; blobs remain in memory.
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    sanadLog.info('test', 'skipped: FIRESTORE_EMULATOR_HOST not set (run npm run test:emu)');
    return;
  }
  const app = initializeApp({ projectId: 'demo-sanad' }, `sanad-emu-storage-${Date.now()}`);
  const db = getFirestore(app);
  try {
    const store = memoryBlobStore();
    const deps = { db, store };
    const env = { SANAD_FILE_LINK_KEY: Buffer.alloc(32, 19).toString('base64') };
    const nowMs = Date.parse('2026-11-21T12:00:00Z');
    const handlerDeps = { ...deps, env, nowMs, runtime: { enabled: true } };
    const subjectA = createHash('sha256').update(`subject-a-${app.name}`).digest('hex');
    const subjectB = createHash('sha256').update(`subject-b-${app.name}`).digest('hex');
    const bytes = Uint8Array.from([0, 12, 254, 255]);
    const stored = await storeFile(deps, { kind: 'cv', subjectKey: subjectA, bytes, contentType: 'application/pdf; version=1.7' });
    assert.equal(stored.error, undefined);
    assert.match(stored.fileId, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(Buffer.from(stored.fileId, 'base64url').length, 16);
    const ref = db.doc(`sanad_files/${stored.fileId}`);
    const metadata = (await ref.get()).data()!;
    assert.equal(metadata.status, 'active');
    assert.equal(metadata.kind, 'cv');
    assert.equal(metadata.subjectKey, subjectA);
    assert.equal(metadata.objectKey, `sanad/cv/${stored.fileId}`);
    assert.equal(metadata.contentType, 'application/pdf');
    assert.equal(metadata.bytes, bytes.length);
    assert.equal(metadata.sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.ok(metadata.createdAt);
    assert.equal(store.calls.put.length, 1);
    assert.equal(store.contents.size, 1);
    assert.deepEqual(await readFileForSubject(deps, stored.fileId, subjectA), { bytes, contentType: 'application/pdf' });
    const reads = store.calls.get.length;
    assert.equal(await readFileForSubject(deps, stored.fileId, subjectB), null);
    assert.equal(store.calls.get.length, reads, 'wrong subjects cannot reach the blob store');

    const token = mintFileToken(stored.fileId, { audience: 'transport' }, env, nowMs);
    const success = await handleSanadFileRequest(token, handlerDeps);
    assert.equal(success.status, 200);
    assert.deepEqual(success.body, bytes);
    assert.deepEqual(success.headers, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'attachment; filename="cv.pdf"',
      'Cache-Control': 'private, no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
      'Content-Length': String(bytes.length),
    });
    const denied = await handleSanadFileRequest('', handlerDeps);
    assert.equal(denied.status, 404);
    assert.equal(denied.body, undefined);
    assert.deepEqual(await handleSanadFileRequest('garbage', handlerDeps), denied);
    const parts = token.split('.');
    parts[1] = Buffer.from(JSON.stringify({ f: 'another-file', exp: nowMs / 1000 + 300, a: 'transport' })).toString('base64url');
    assert.deepEqual(await handleSanadFileRequest(parts.join('.'), handlerDeps), denied);
    assert.deepEqual(await handleSanadFileRequest(mintFileToken('missing-file', { audience: 'staff' }, env, nowMs), handlerDeps), denied);
    assert.deepEqual(await handleSanadFileRequest(token, { ...handlerDeps, runtime: { enabled: false } }), denied);
    assert.deepEqual(await handleSanadFileRequest(token, { ...handlerDeps, nowMs: nowMs + 300_000 }), denied);
    const blob = store.contents.get(metadata.objectKey)!;
    store.contents.delete(metadata.objectKey);
    assert.deepEqual(await handleSanadFileRequest(token, handlerDeps), denied);
    store.contents.set(metadata.objectKey, blob);
    await revokeFile(db, stored.fileId, 'customer request');
    const revoked = (await ref.get()).data()!;
    assert.equal(revoked.status, 'revoked');
    assert.equal(revoked.revokeReason, 'customer request');
    assert.ok(revoked.revokedAt);
    assert.deepEqual(await handleSanadFileRequest(token, handlerDeps), denied, 'the very same token must stop working immediately');
    assert.equal(await readFileForSubject(deps, stored.fileId, subjectA), null);

    const a = await storeFile(deps, { kind: 'voice', subjectKey: subjectA, bytes, contentType: ' audio/ogg; codecs=opus ' });
    assert.equal((await db.doc(`sanad_files/${a.fileId}`).get()).data()!.contentType, 'audio/ogg');
    const b = await storeFile(deps, { kind: 'image', subjectKey: subjectB, bytes, contentType: 'image/png' });
    const failingStore: SanadBlobStore = { ...store, async put() { throw new Error('private request payload'); } };
    const failed = await storeFile({ db, store: failingStore }, { kind: 'kit', subjectKey: subjectA, bytes, contentType: 'application/pdf' });
    assert.deepEqual(failed, { fileId: failed.fileId, error: 'blob_put_failed' });
    assert.equal((await db.doc(`sanad_files/${failed.fileId}`).get()).data()!.status, 'pending');
    assert.deepEqual(await handleSanadFileRequest(mintFileToken(failed.fileId, { audience: 'staff' }, env, nowMs), handlerDeps), denied);
    await revokeSubjectFiles(db, subjectA, 'subject removed');
    for (const file of [a, failed]) {
      const data = (await db.doc(`sanad_files/${file.fileId}`).get()).data()!;
      assert.equal(data.status, 'revoked');
      assert.equal(data.revokeReason, 'subject removed');
    }
    assert.equal((await ref.get()).data()!.revokeReason, 'customer request', 'already revoked records remain unchanged');
    assert.equal((await db.doc(`sanad_files/${b.fileId}`).get()).data()!.status, 'active');
    assert.equal((await handleSanadFileRequest(mintFileToken(b.fileId, { audience: 'customer' }, env, nowMs), handlerDeps)).status, 200);

    await purgeFile(deps, stored.fileId);
    assert.equal(store.contents.has(metadata.objectKey), false);
    assert.deepEqual(store.calls.delete, [metadata.objectKey]);
    const tombstone = (await ref.get()).data()!;
    assert.deepEqual(Object.keys(tombstone).sort(), ['kind', 'purgedAt', 'status', 'subjectKey']);
    assert.equal(tombstone.status, 'purged');
    assert.equal(tombstone.kind, 'cv');
    assert.equal(tombstone.subjectKey, subjectA);
    assert.ok(tombstone.purgedAt);
    for (const field of ['objectKey', 'sha256', 'contentType', 'bytes']) assert.equal(field in tombstone, false);
    await purgeFile(deps, stored.fileId);
    assert.equal(store.calls.delete.length, 1, 'second purge must not touch storage');
    assert.deepEqual((await ref.get()).data(), tombstone);
    assert.deepEqual(await handleSanadFileRequest(token, handlerDeps), denied);
    assert.equal(await readFileForSubject(deps, stored.fileId, subjectA), null);
    await purgeFile(deps, 'missing-file');
    assert.equal(store.calls.delete.length, 1);

    // Revocation during an in-flight upload must win over activation.
    const revokeDuringPut: SanadBlobStore = { ...store, async put(objectKey, data, type) {
      await store.put(objectKey, data, type);
      await revokeFile(db, objectKey.split('/')[2], 'upload revoked');
    } };
    const raced = await storeFile({ db, store: revokeDuringPut }, { kind: 'pdf', subjectKey: subjectA, bytes, contentType: 'application/pdf' });
    assert.equal((await db.doc(`sanad_files/${raced.fileId}`).get()).data()!.status, 'revoked');
    const purgeDuringPut: SanadBlobStore = { ...store, async put(objectKey, data, type) {
      await purgeFile(deps, objectKey.split('/')[2]);
      await store.put(objectKey, data, type);
    } };
    const purgedRace = await storeFile({ db, store: purgeDuringPut }, { kind: 'pdf', subjectKey: subjectA, bytes, contentType: 'application/pdf' });
    assert.equal((await db.doc(`sanad_files/${purgedRace.fileId}`).get()).data()!.status, 'purged');
    assert.equal(store.contents.has(`sanad/pdf/${purgedRace.fileId}`), false);

    // Exercise every accepted MIME type, including the exact size boundary.
    for (const [kind, types] of [
      ['cv', ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']],
      ['voice', ['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/webm', 'audio/wav']],
      ['image', ['image/jpeg', 'image/png', 'image/webp']], ['pdf', ['application/pdf']], ['kit', ['application/pdf']],
    ] as const) {
      for (const contentType of types) {
        const file = await storeFile(deps, { kind, subjectKey: subjectB, bytes, contentType });
        assert.equal((await db.doc(`sanad_files/${file.fileId}`).get()).data()!.status, 'active');
      }
    }
    const boundary = await storeFile(deps, { kind: 'pdf', subjectKey: subjectB, bytes: new Uint8Array(MAX_FILE_BYTES), contentType: 'application/pdf' });
    assert.equal((await db.doc(`sanad_files/${boundary.fileId}`).get()).data()!.bytes, MAX_FILE_BYTES);
    sanadLog.info('test', 'emulator storage lifecycle, serving, revocation, isolation, and purge passed');
  } finally {
    await deleteApp(app);
  }
}

main().catch((error) => { sanadLog.error('test', 'emulator storage suite failed', error); process.exitCode = 1; });
