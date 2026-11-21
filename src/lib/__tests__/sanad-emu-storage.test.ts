import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { sanadLog } from '../sanad/redact';
import { memoryBlobStore, type SanadBlobStore } from '../sanad/storage/blob-store';
import { MAX_FILE_BYTES, purgeFile, readFileForSubject, revokeFile, revokeSubjectFiles, storeFile } from '../sanad/storage/files';
import { mintFileToken } from '../sanad/storage/links';
import { handleSanadFileRequest } from '../sanad/storage/serve';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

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
    assert.ok(b.fileId);
    const failingStore: SanadBlobStore = { ...store, async put() { throw new Error('private request payload'); } };
    const failed = await storeFile({ db, store: failingStore }, { kind: 'kit', subjectKey: subjectA, bytes, contentType: 'application/pdf' });
    assert.ok(failed.fileId);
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
    assert.deepEqual(store.calls.delete, [`sanad/kit/${failed.fileId}`, metadata.objectKey]);
    const tombstone = (await ref.get()).data()!;
    assert.deepEqual(Object.keys(tombstone).sort(), ['kind', 'objectKey', 'purgedAt', 'status', 'subjectKey']);
    assert.equal(tombstone.objectKey, metadata.objectKey);
    assert.equal(tombstone.status, 'purged');
    assert.equal(tombstone.kind, 'cv');
    assert.equal(tombstone.subjectKey, subjectA);
    assert.ok(tombstone.purgedAt);
    for (const field of ['sha256', 'contentType', 'bytes']) assert.equal(field in tombstone, false);
    await purgeFile(deps, stored.fileId);
    assert.equal(store.calls.delete.length, 3, 'second purge retries the idempotent blob delete');
    assert.deepEqual((await ref.get()).data(), tombstone);
    assert.deepEqual(await handleSanadFileRequest(token, handlerDeps), denied);
    assert.equal(await readFileForSubject(deps, stored.fileId, subjectA), null);
    await purgeFile(deps, 'missing-file');
    assert.equal(store.calls.delete.length, 3);

    // Revocation during an in-flight upload must win over activation.
    const revokeDuringPut: SanadBlobStore = { ...store, async put(objectKey, data, type) {
      await store.put(objectKey, data, type);
      await revokeFile(db, objectKey.split('/')[2], 'upload revoked');
    } };
    const raced = await storeFile({ db, store: revokeDuringPut }, { kind: 'pdf', subjectKey: subjectB, bytes, contentType: 'application/pdf' });
    assert.equal((await db.doc(`sanad_files/${raced.fileId}`).get()).data()!.status, 'revoked');
    const purgeDuringPut: SanadBlobStore = { ...store, async put(objectKey, data, type) {
      await purgeFile(deps, objectKey.split('/')[2]);
      await store.put(objectKey, data, type);
    } };
    const purgedRace = await storeFile({ db, store: purgeDuringPut }, { kind: 'pdf', subjectKey: subjectB, bytes, contentType: 'application/pdf' });
    assert.equal((await db.doc(`sanad_files/${purgedRace.fileId}`).get()).data()!.status, 'purged');
    assert.equal(store.contents.has(`sanad/pdf/${purgedRace.fileId}`), false);
    const ambiguousPut: SanadBlobStore = { ...store, async put(objectKey, data, type) {
      await purgeFile(deps, objectKey.split('/')[2]);
      await store.put(objectKey, data, type);
      throw new Error('upload response lost');
    } };
    const ambiguous = await storeFile({ db, store: ambiguousPut }, { kind: 'pdf', subjectKey: subjectB, bytes, contentType: 'application/pdf' });
    assert.equal(ambiguous.error, 'blob_put_failed');
    assert.equal((await db.doc(`sanad_files/${ambiguous.fileId}`).get()).data()!.status, 'purged');
    assert.equal(store.contents.has(`sanad/pdf/${ambiguous.fileId}`), false);

    for (const mode of ['file', 'subject'] as const) {
      for (const reader of ['serve', 'subject'] as const) {
        const subjectKey = createHash('sha256').update(`${app.name}-${mode}-${reader}`).digest('hex');
        const file = await storeFile(deps, { kind: 'pdf', subjectKey, bytes, contentType: 'application/pdf' });
        assert.ok(file.fileId);
        const started = deferred();
        const release = deferred();
        const paused: SanadBlobStore = { ...store, async get(key) {
          const blob = await store.get(key);
          started.resolve();
          await release.promise;
          return blob;
        } };
        const reading = reader === 'serve'
          ? handleSanadFileRequest(mintFileToken(file.fileId, { audience: 'staff' }, env, nowMs), { ...handlerDeps, store: paused })
          : readFileForSubject({ db, store: paused }, file.fileId, subjectKey);
        await started.promise;
        try {
          if (mode === 'file') await revokeFile(db, file.fileId, 'revoked during read');
          else await db.doc(`sanad_file_subjects/${subjectKey}`).set({ revoked: true });
        } finally { release.resolve(); }
        const result = await reading;
        if (reader === 'serve') assert.equal((result as { status: number }).status, 404);
        else assert.equal(result, null);
      }
    }

    // Hold the first delete open while the upload writes bytes and attempts activation.
    const putStarted = deferred();
    const allowPut = deferred();
    const deleteStarted = deferred();
    const allowDelete = deferred();
    const racingBlobs = memoryBlobStore();
    let racingKey = '';
    let deletes = 0;
    const pausedStore: SanadBlobStore = {
      ...racingBlobs,
      async put(key, data, type) {
        racingKey = key;
        putStarted.resolve();
        await allowPut.promise;
        await racingBlobs.put(key, data, type);
      },
      async delete(key) {
        await racingBlobs.delete(key);
        if (++deletes === 1) { deleteStarted.resolve(); await allowDelete.promise; }
      },
    };
    const racingDeps = { db, store: pausedStore };
    const uploading = storeFile(racingDeps, { kind: 'pdf', subjectKey: subjectB, bytes, contentType: 'application/pdf' });
    await putStarted.promise;
    const racingId = racingKey.split('/')[2];
    const purging = purgeFile(racingDeps, racingId);
    try {
      await deleteStarted.promise;
      const racingToken = mintFileToken(racingId, { audience: 'transport' }, env, nowMs);
      assert.equal((await handleSanadFileRequest(racingToken, { ...handlerDeps, store: pausedStore })).status, 404);
      allowPut.resolve();
      await uploading;
    } finally {
      allowPut.resolve();
      allowDelete.resolve();
      await Promise.allSettled([uploading, purging]);
    }
    await purging;
    assert.equal(racingBlobs.contents.has(racingKey), false, 'an upload cannot leave bytes behind after the first delete');
    const racedTombstone = (await db.doc(`sanad_files/${racingId}`).get()).data()!;
    assert.equal(racedTombstone.status, 'purged');
    assert.equal(racedTombstone.objectKey, racingKey);

    // A completed purge must remain retryable if an upload arrives after its delete.
    const latePutStarted = deferred();
    const releaseLatePut = deferred();
    const lateBlobs = memoryBlobStore();
    let lateKey = '';
    let failCleanup = false;
    const cleanupErrors: unknown[][] = [];
    const lateStore: SanadBlobStore = { ...lateBlobs,
      async put(key, data, type) {
        lateKey = key;
        latePutStarted.resolve();
        await releaseLatePut.promise;
        await lateBlobs.put(key, data, type);
      },
      async delete(key) {
        if (failCleanup) { failCleanup = false; throw new Error('private cleanup error'); }
        await lateBlobs.delete(key);
      },
    };
    const lateDeps = { db, store: lateStore };
    const originalError = sanadLog.error;
    sanadLog.error = (...args) => { cleanupErrors.push(args); };
    const latePut = storeFile(lateDeps, { kind: 'pdf', subjectKey: subjectB, bytes, contentType: 'application/pdf' });
    try {
      await latePutStarted.promise;
      const lateId = lateKey.split('/')[2];
      await purgeFile(lateDeps, lateId);
      assert.equal((await db.doc(`sanad_files/${lateId}`).get()).data()!.status, 'purged');
      failCleanup = true;
      releaseLatePut.resolve();
      await assert.rejects(latePut, /private cleanup error/);
      assert.equal(lateBlobs.contents.has(lateKey), true);
      assert.deepEqual(cleanupErrors, [['storage', 'late blob cleanup failed']]);
      await purgeFile(lateDeps, lateId);
      assert.equal(lateBlobs.contents.has(lateKey), false);
    } finally {
      releaseLatePut.resolve();
      await Promise.allSettled([latePut]);
      sanadLog.error = originalError;
    }

    // A failed delete leaves its object identity available for the next purge attempt.
    const retryFile = await storeFile(deps, { kind: 'pdf', subjectKey: subjectB, bytes, contentType: 'application/pdf' });
    assert.ok(retryFile.fileId);
    await assert.rejects(purgeFile({ db, store: { ...store, async delete() { throw new Error('test delete failure'); } } }, retryFile.fileId));
    const retryData = (await db.doc(`sanad_files/${retryFile.fileId}`).get()).data()!;
    assert.equal(retryData.status, 'purging');
    assert.ok(retryData.objectKey);
    await purgeFile(deps, retryFile.fileId);
    assert.equal(store.contents.has(retryData.objectKey), false);
    assert.equal((await db.doc(`sanad_files/${retryFile.fileId}`).get()).data()!.status, 'purged');

    // Pause both metadata creation entry points so revocation wins before any document exists.
    const beforeCreate = deferred();
    const allowCreate = deferred();
    let lateFileId = '';
    const delayedDb = Object.create(db) as Firestore;
    delayedDb.collection = ((path: string) => {
      const collection = db.collection(path);
      if (path === 'sanad_files') {
        const originalDoc = collection.doc.bind(collection);
        collection.doc = ((id: string) => {
          lateFileId = id;
          const fileRef = originalDoc(id);
          const originalCreate = fileRef.create.bind(fileRef);
          fileRef.create = async (...args) => { beforeCreate.resolve(); await allowCreate.promise; return originalCreate(...args); };
          return fileRef;
        }) as typeof collection.doc;
      }
      return collection;
    }) as Firestore['collection'];
    delayedDb.runTransaction = (async (...args: Parameters<Firestore['runTransaction']>) => {
      beforeCreate.resolve();
      await allowCreate.promise;
      return db.runTransaction(...args);
    }) as Firestore['runTransaction'];
    const blockedSubject = `blocked_${app.name}`;
    const beforePuts = store.calls.put.length;
    const lateUpload = storeFile({ db: delayedDb, store }, { kind: 'pdf', subjectKey: blockedSubject, bytes, contentType: 'application/pdf' });
    try {
      await beforeCreate.promise;
      await revokeSubjectFiles(db, blockedSubject, 'subject removed before metadata');
    } finally { allowCreate.resolve(); }
    assert.deepEqual(await lateUpload, { error: 'subject_revoked' });
    assert.equal(store.calls.put.length, beforePuts);
    assert.equal((await db.collection('sanad_files').where('subjectKey', '==', blockedSubject).get()).empty, true);
    assert.equal((await handleSanadFileRequest(mintFileToken(lateFileId, { audience: 'transport' }, env, nowMs), handlerDeps)).status, 404);
    const barrier = (await db.doc(`sanad_file_subjects/${blockedSubject}`).get()).data()!;
    assert.equal(barrier.revoked, true);
    assert.ok(barrier.revokedAt);
    assert.equal(barrier.reason, 'subject removed before metadata');

    const activationSubject = `activation_${app.name}`;
    const barrierDuringPut: SanadBlobStore = { ...store, async put(key, data, type) {
      await store.put(key, data, type);
      await db.doc(`sanad_file_subjects/${activationSubject}`).set({ revoked: true, revokedAt: new Date(), reason: 'activation barrier' });
    } };
    const blockedActivation = await storeFile({ db, store: barrierDuringPut }, { kind: 'pdf', subjectKey: activationSubject, bytes, contentType: 'application/pdf' });
    assert.ok(blockedActivation.fileId);
    const activationData = (await db.doc(`sanad_files/${blockedActivation.fileId}`).get()).data()!;
    assert.equal(activationData.status, 'revoked');
    assert.equal(activationData.revokeReason, 'activation barrier');
    assert.equal((await handleSanadFileRequest(mintFileToken(blockedActivation.fileId, { audience: 'customer' }, env, nowMs), handlerDeps)).status, 404);

    const downloadSubject = `download_${app.name}`;
    const download = await storeFile(deps, { kind: 'pdf', subjectKey: downloadSubject, bytes, contentType: 'application/pdf' });
    assert.ok(download.fileId);
    const downloadToken = mintFileToken(download.fileId, { audience: 'customer' }, env, nowMs);
    assert.equal((await handleSanadFileRequest(downloadToken, handlerDeps)).status, 200);
    assert.ok(await readFileForSubject(deps, download.fileId, downloadSubject));
    await db.doc(`sanad_file_subjects/${downloadSubject}`).set({ revoked: true });
    assert.equal((await db.doc(`sanad_files/${download.fileId}`).get()).data()!.status, 'active');
    const beforeBarrierReads = store.calls.get.length;
    assert.equal((await handleSanadFileRequest(downloadToken, handlerDeps)).status, 404);
    assert.equal(await readFileForSubject(deps, download.fileId, downloadSubject), null);
    assert.equal(store.calls.get.length, beforeBarrierReads, 'a subject barrier stops blob reads even when file revocation is incomplete');

    const unavailableBarrierDb = Object.create(db) as Firestore;
    unavailableBarrierDb.collection = ((path: string) => {
      if (path === 'sanad_file_subjects') throw new Error('barrier unavailable');
      return db.collection(path);
    }) as Firestore['collection'];
    const unavailableDeps = { ...handlerDeps, db: unavailableBarrierDb };
    const activeToken = mintFileToken(b.fileId, { audience: 'customer' }, env, nowMs);
    assert.equal((await handleSanadFileRequest(activeToken, unavailableDeps)).status, 404);
    assert.equal(await readFileForSubject(unavailableDeps, b.fileId, subjectB), null);
    assert.equal(store.calls.get.length, beforeBarrierReads, 'barrier read failures deny access before blob reads');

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
