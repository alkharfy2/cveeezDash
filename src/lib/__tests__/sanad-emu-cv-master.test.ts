import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { fixtureMaster } from './sanad-cv-helpers';
import { finishMaster } from '../sanad/cv/master';
import { approveMaster, attachMasterPdf, readMaster, saveMasterVersion } from '../sanad/cv/store';
import { storeMasterPdf } from '../sanad/cv/store-pdf';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { readFileForSubject, SANAD_FILES_COLLECTION, SANAD_FILE_SUBJECTS_COLLECTION } from '../sanad/storage/files';
import { ensureConversation, conversationRef } from '../sanad/funnel/store';
import { purgeConversation, runSanadPurge, RETENTION_DAYS } from '../sanad/funnel/purge';
import { sanadLog } from '../sanad/redact';
import { tinyPdf } from './sanad-funnel-fixtures';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { sanadLog.info('test', 'Skipped master store: FIRESTORE_EMULATOR_HOST not set'); return; }
  const app = initializeApp({ projectId: `demo-sanad-cv-${randomUUID().slice(0, 8)}` }, `master-${randomUUID()}`), db = getFirestore(app);
  const nowMs = Date.parse('2026-11-23T12:00:00Z'), master = await fixtureMaster(), store = memoryBlobStore();
  const subjectId = 'synthetic-master-subject';
  const save = (expectedVersion: number) => saveMasterVersion(db, 'master-test', subjectId, master, { origin: 'extracted', expectedVersion, nowMs });
  try {
    await db.doc('sanad_test/warmup').get();
    const race = await Promise.all([save(0), save(0)]); assert.equal(race.filter(r => r.ok).length, 1);
    assert.equal(race.filter(r => !r.ok && r.error === 'conflict').length, 1);
    assert.deepEqual(await approveMaster(db, 'master-test', { hash: master.hash, inboundId: 'approval-1', nowMs }), { ok: false, error: 'missing_pdf' });
    const stored = await storeMasterPdf({ db, store }, 'master-test', { masterHash: master.hash, pdf: tinyPdf(), pages: 1, lang: 'en', nowMs });
    assert(stored.ok); assert.equal(stored.doc.status, 'awaiting_approval'); assert(stored.doc.pdf);
    assert(await readFileForSubject({ db, store }, stored.doc.pdf.fileId, subjectId));
    assert.equal((await db.collection(SANAD_FILES_COLLECTION).doc(stored.doc.pdf.fileId).get()).data()?.kind, 'pdf');
    assert.deepEqual(await attachMasterPdf(db, 'master-test', { ...stored.doc.pdf, masterHash: '0'.repeat(64), nowMs }), { ok: false, error: 'stale_hash' });
    assert.deepEqual(await approveMaster(db, 'master-test', { hash: '0'.repeat(64), inboundId: 'bad', nowMs }), { ok: false, error: 'stale_hash' });
    const approved = await approveMaster(db, 'master-test', { hash: master.hash, inboundId: 'approval-1', nowMs }); assert(approved.ok);
    const repeat = await approveMaster(db, 'master-test', { hash: master.hash, inboundId: 'approval-2', nowMs: nowMs + 1 });
    assert.deepEqual(repeat, approved); assert.equal(approved.doc.status, 'approved'); assert.equal(approved.doc.approval?.version, 1);
    const next = structuredClone(master); next.version++; next.clauses[0].text = 'Another Synthetic Name'; next.clauses[0].origin = 'customer_edit';
    next.clauses[0].verbatim = true; finishMaster(next);
    const second = await saveMasterVersion(db, 'master-test', subjectId, next, { origin: 'customer_edit', expectedVersion: 1, nowMs: nowMs + 2 }); assert(second.ok);
    assert.equal(second.doc.approval, null); assert.equal(second.doc.pdf, null); assert.equal(second.doc.status, 'draft');
    assert.equal(second.doc.history[0].origin, 'extracted');
    assert.equal(second.doc.history.length, 2); assert.equal(second.doc.history[1].origin, 'customer_edit');
    assert.deepEqual(await attachMasterPdf(db, 'master-test', { ...stored.doc.pdf, nowMs }), { ok: false, error: 'stale_hash' });
    assert.deepEqual(await saveMasterVersion(db, 'master-test', 'another-synthetic-subject', { ...next, version: 3 }, { origin: 'extracted', expectedVersion: 2, nowMs }), { ok: false, error: 'subject_mismatch' });
    const invalid = structuredClone(next); invalid.sections.name = invalid.sections.skills[0]; invalid.version++;
    assert.deepEqual(await saveMasterVersion(db, 'master-test', subjectId, invalid, { origin: 'extracted', expectedVersion: 2, nowMs }), { ok: false, error: 'invalid_master' });
    assert.deepEqual(second.doc.cleanupFileIds, [stored.doc.pdf.fileId], 'correction preserves durable cleanup ownership');
    assert(await readFileForSubject({ db, store }, stored.doc.pdf.fileId, subjectId), 'prior PDF remains until replacement approval');
    const replacement = await storeMasterPdf({ db, store }, 'master-test', {
      masterHash: next.hash, pdf: tinyPdf(), pages: 1, lang: 'en', nowMs: nowMs + 3,
    });
    assert(replacement.ok); assert(replacement.doc.pdf);
    const oldFileRef = db.collection(SANAD_FILES_COLLECTION).doc(stored.doc.pdf.fileId);
    const oldObjectKey = (await oldFileRef.get()).data()!.objectKey as string;
    const replacementApproval = { hash: next.hash, inboundId: 'replacement-approval', nowMs: nowMs + 4 };
    let failedDeletes = 0;
    const failingStore = { ...store, async delete() { failedDeletes++; throw new Error('synthetic deletion failure'); } };
    assert((await approveMaster(db, 'master-test', replacementApproval, failingStore)).ok);
    assert.equal(failedDeletes, 1, 'replacement approval attempts prior PDF cleanup');
    assert.equal((await oldFileRef.get()).data()?.status, 'purging', 'failed cleanup retires prior PDF');
    assert.equal(await readFileForSubject({ db, store }, stored.doc.pdf.fileId, subjectId), null, 'retired PDF cannot be read');
    assert(store.contents.has(oldObjectKey), 'failed cleanup leaves blob for retry');
    assert.deepEqual((await readMaster(db, 'master-test'))!.cleanupFileIds, [stored.doc.pdf.fileId], 'failed cleanup retains ownership');
    assert(await readFileForSubject({ db, store }, replacement.doc.pdf.fileId, subjectId), 'replacement PDF remains active');
    assert((await approveMaster(db, 'master-test', replacementApproval, store)).ok);
    assert.equal((await oldFileRef.get()).data()?.status, 'purged', 'repeated approval retries failed cleanup');
    assert.equal(store.contents.has(oldObjectKey), false);
    assert.deepEqual((await readMaster(db, 'master-test'))!.cleanupFileIds, []);
    assert(await readFileForSubject({ db, store }, replacement.doc.pdf.fileId, subjectId), 'retry preserves replacement PDF');

    // A second render can replace a PDF without changing the master hash.
    const applicationRef = db.collection('sanad_tailored').doc('master-pdf-reference');
    await applicationRef.set({ cv: { fileId: replacement.doc.pdf.fileId } });
    const rerendered = await storeMasterPdf({ db, store }, 'master-test', {
      masterHash: next.hash, pdf: tinyPdf(), pages: 1, lang: 'en', nowMs: nowMs + 5,
    });
    assert(rerendered.ok); assert(rerendered.doc.pdf);
    assert((await approveMaster(db, 'master-test', replacementApproval, store)).ok);
    assert(await readFileForSubject({ db, store }, replacement.doc.pdf.fileId, subjectId), 'application-referenced PDF is preserved');
    assert.deepEqual((await readMaster(db, 'master-test'))!.cleanupFileIds, [replacement.doc.pdf.fileId], 'application reference defers cleanup');
    await applicationRef.delete();
    assert((await approveMaster(db, 'master-test', replacementApproval, store)).ok);
    assert.equal((await db.collection(SANAD_FILES_COLLECTION).doc(replacement.doc.pdf.fileId).get()).data()?.status, 'purged',
      'deferred cleanup retries after application reference is removed');
    assert(await readFileForSubject({ db, store }, rerendered.doc.pdf.fileId, subjectId), 'same-version replacement remains active');
    const reextracted = await saveMasterVersion(db, 'master-test', subjectId, { ...master, version: 3 },
      { origin: 'extracted', expectedVersion: 2, nowMs: nowMs + 3 });
    assert(reextracted.ok); assert.equal(reextracted.doc.history[2].origin, 'extracted');
    assert.deepEqual(reextracted.doc.cleanupFileIds, [rerendered.doc.pdf.fileId], 'later corrections retain replaced PDF ownership');
    for (const version of Array.from({ length: 20 }, (_, n) => n + 4)) {
      assert((await saveMasterVersion(db, 'master-test', subjectId, { ...next, version }, { origin: 'extracted', expectedVersion: version - 1, nowMs: nowMs + version })).ok);
    }
    assert.equal((await readMaster(db, 'master-test'))!.history.length, 20);
    assert.equal((await readMaster(db, 'master-test'))!.history[0].version, 4);
    assert.equal(await readMaster(db, 'absent'), null);
    for (const reason of ['retention', 'erasure'] as const) {
      const convId = `purge-${reason}`, old = nowMs - (RETENTION_DAYS + 1) * 86_400_000;
      const conv = await ensureConversation(db, { convId, transport: 'sim', numberHash: convId, nowMs: old, synthetic: true });
      await conversationRef(db, convId).update({ 'state.lastGenuineInboundMs': old });
      assert((await saveMasterVersion(db, convId, conv.subjectId, master, { origin: 'extracted', expectedVersion: 0, nowMs: old })).ok);
      assert((await storeMasterPdf({ db, store }, convId, { masterHash: master.hash, pdf: tinyPdf(), pages: 1, lang: 'en', nowMs: old })).ok);
      if (reason === 'retention') {
        await conversationRef(db, convId).update({ 'state.paid': { activationId: 'expired-subscriber', atMs: old, by: 'test' } });
        await db.doc(`sanad_subscriptions/${convId}`).set({ status: 'active', endsAtMs: nowMs - 1, expiredAtMs: null });
      }
      if (reason === 'erasure') await conversationRef(db, convId).update({ subjectId: 'fresh-synthetic-subject', revokedSubjects: [conv.subjectId],
        purge: { dueAtMs: nowMs - 1 }, 'state.erasureRequestedAtMs': nowMs - 1 });
      if (reason === 'retention') assert.equal((await runSanadPurge({ db, blobStore: store }, nowMs)).retention, 1, 'D5-expired-subscriber-discovered');
      else await purgeConversation({ db, blobStore: store }, convId, reason, nowMs);
      assert.equal(await readMaster(db, convId), null, `${reason} deletes master, including D5 expired subscribers`);
      const files = await db.collection(SANAD_FILES_COLLECTION).where('subjectKey', '==', conv.subjectId).get();
      assert(files.docs.every(file => file.data().status === 'purged'));
      assert.deepEqual(await saveMasterVersion(db, convId, conv.subjectId, master, { origin: 'extracted', expectedVersion: 0, nowMs }), { ok: false, error: 'subject_revoked' });
    }
    const fresh = await ensureConversation(db, { convId: 'fresh', transport: 'sim', numberHash: 'fresh', nowMs, synthetic: true });
    await conversationRef(db, 'fresh').update({ revokedSubjects: ['retired-synthetic-subject'], purge: { dueAtMs: nowMs - 1 }, 'state.erasureRequestedAtMs': nowMs - 1 });
    assert((await saveMasterVersion(db, 'fresh', fresh.subjectId, master, { origin: 'extracted', expectedVersion: 0, nowMs })).ok);
    await purgeConversation({ db, blobStore: store }, 'fresh', 'erasure', nowMs);
    assert(await readMaster(db, 'fresh'), 'erasing a retired subject preserves a fresh master');
    await db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(subjectId).set({ revoked: true });
    assert.deepEqual(await saveMasterVersion(db, 'master-test', subjectId, { ...next, version: 24 }, { origin: 'extracted', expectedVersion: 23, nowMs }), { ok: false, error: 'subject_revoked' });
    console.log('✓ master store races/fences, private PDF, hash approval, replacement cleanup/retry, application references, history, erasure/retention and fresh-subject isolation');
  } finally { await db.terminate(); await deleteApp(app); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
