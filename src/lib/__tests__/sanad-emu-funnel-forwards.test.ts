import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { fakeProvider, NO_ANSWER } from '../sanad/llm/fake';
import { SanadBudgetDenied } from '../sanad/llm/types';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { readFileForSubject, storeFile } from '../sanad/storage/files';
import { recordForward, SANAD_FORWARDS_COLLECTION, type ForwardDeps } from '../sanad/funnel/forwards';
import { buildFunnelServices } from '../sanad/funnel/services';
import { runSanadPurge } from '../sanad/funnel/purge';
import { runFunnelTurn, resetSimConversation } from '../sanad/funnel/runner';
import { conversationIdFor } from '../sanad/funnel/ids';
import { conversationRef, ensureConversation } from '../sanad/funnel/store';
import { purgeUnownedSimUpload } from '../sanad/funnel/sim-api';
import { COL } from '../sanad/jobs/store';
import { sanadLog } from '../sanad/redact';

const NOW = Date.parse('2026-11-22T12:00:00Z'), DAY = 86_400_000;
const POST = 'مطلوب محاسب تكاليف\nللعمل في مصنع بالقاهرة بخبرة ثلاث سنوات وإجادة برنامج Excel. للتقديم ارسل CV إلى hr@synthetic.test';
const WRAPPED = `شوف دي يا سند 👇\n${POST}\nابعتهالي النهارده`;
const FEE = POST + '\nلازم تدفع 500 جنيه رسوم';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    sanadLog.info('test', 'Skipped funnel forwards: FIRESTORE_EMULATOR_HOST not set'); return;
  }
  const projectId = `demo-sanad-forwards-${randomUUID().slice(0, 8)}`;
  const app = initializeApp({ projectId }, projectId), db = getFirestore(app);
  const blobStore = memoryBlobStore();
  const env = { NODE_ENV: 'test', SANAD_ID_PEPPER: 'forward-test-only-'.repeat(3) };
  const provider = fakeProvider({ isJobPost: true, postText: POST });
  let mxCalls = 0, fileReads = 0;
  const deps: ForwardDeps = { db, nowMs: NOW, convId: 'forward-test', numberHash: 'test-number-hash', providers: [provider], env,
    readFile: async () => { fileReads++; return Uint8Array.of(1, 2, 3); },
    mx: { resolveMx: async domain => {
      assert.equal(domain, 'synthetic.test'); mxCalls++; return [{ exchange: 'mx.synthetic.test', priority: 10 }];
    } } };
  const record = (inboundId: string) => db.collection(SANAD_FORWARDS_COLLECTION).doc(`${deps.convId}_${inboundId}`);
  const textInput = (inboundId: string, text = WRAPPED) => ({ kind: 'text' as const, text, inboundId });
  const image = { kind: 'image' as const, inboundId: 'image', file: { fileId: 'private-image', mimeType: 'image/png', bytes: 3 } };
  const poolSize = async () => (await db.collection(COL.postings).get()).size;
  try {
    const conv = await ensureConversation(db, { convId: deps.convId, transport: 'sim', numberHash: deps.numberHash, nowMs: NOW - 90 * DAY });
    await conversationRef(db, deps.convId).update({ 'state.lastGenuineInboundMs': NOW - 90 * DAY });
    assert.deepEqual(await recordForward(deps, textInput('verbatim')), { ok: true, status: 'private' });
    assert.equal(mxCalls, 1); assert.equal(provider.calls.length, 1);
    const request = provider.calls[0];
    assert.equal(request.label, 'sanad.forward-extract'); assert.equal(request.dataClass, 'customer');
    assert.equal(request.maxTokens, 3000); assert.equal(request.user, `<<<MESSAGE>>>\n${WRAPPED}\n<<<END>>>`);
    assert.equal(request.jsonSchema?.additionalProperties, false);
    assert.deepEqual(request.jsonSchema?.required, ['isJobPost', 'postText']);
    assert.equal(await poolSize(), 0); assert.equal((await db.collection(COL.vacancies).get()).size, 0);
    const privatePost = (await record('verbatim').get()).data()!;
    assert.equal(privatePost.status, 'private'); assert.equal(privatePost.postText, POST); assert.equal(privatePost.verbatim, true);
    assert.equal('postingId' in privatePost, false); assert.equal('vacancyId' in privatePost, false);
    assert.equal(privatePost.numberHash, deps.numberHash); assert.equal(privatePost.kind, 'text'); assert.equal(privatePost.atMs, NOW);
    // A retry returns the persisted decision without spending, reading a file or changing the pool.
    assert.deepEqual(await recordForward({ ...deps, providers: [] }, textInput('verbatim', 'different retry')), { ok: true, status: 'private' });
    assert.equal(provider.calls.length, 1); assert.equal(mxCalls, 1);
    assert.equal((await db.collection(SANAD_FORWARDS_COLLECTION).get()).size, 1);

    for (const [id, postText, original, status] of [
      ['paraphrase', POST.replace('للعمل في مصنع', 'للعمل لدى شركة'), WRAPPED, 'private'],
      ['changed-address', POST.replace('hr@synthetic.test', 'jobs@synthetic.test'), WRAPPED, 'private'],
      ['short', 'مطلوب محاسب hr@synthetic.test', WRAPPED, 'private'],
      ['fee', FEE, FEE, 'rejected'],
      // A paraphrased fee post is still refused: the scam verdict doesn't depend on provenance.
      ['fee-paraphrase', FEE.replace('للعمل في مصنع', 'للعمل لدى شركة'), FEE, 'rejected'],
      // Nothing to apply to is not a scam: kept privately, never pooled.
      ['no-route', 'مطلوب محاسب تكاليف للعمل في مصنع بالقاهرة بخبرة ثلاث سنوات وإجادة برنامج Excel وإعداد التقارير الشهرية', null, 'private'],
    ] as const) {
      const p = fakeProvider({ isJobPost: true, postText, extra: 'ignored by lenient validation' });
      assert.deepEqual(await recordForward({ ...deps, providers: [p] }, textInput(id, original ?? postText)), { ok: true, status });
      assert.equal(p.calls.length, 1); assert.equal(await poolSize(), 0);
      const saved = (await record(id).get()).data()!;
      assert.equal(saved.status, status); assert.equal(saved.postText, postText);
      assert.equal(typeof saved.verbatim, 'boolean');
      assert.equal('postingId' in saved, false); assert.equal('vacancyId' in saved, false);
      if (id === 'fee') { assert.equal(saved.disposition, 'drop'); assert.ok(saved.reasons.includes('fee_request')); }
    }
    // F3: even a verbatim extract containing the customer's private wrapper stays private.
    const sensitive = POST + '\nأنا أحمد، مرتبي الحالي ١٢٠٠٠ جنيه، قدّملي عليها';
    assert.deepEqual(await recordForward({ ...deps, providers: [fakeProvider({ isJobPost: true, postText: sensitive })] },
      textInput('private-wrapper', sensitive)), { ok: true, status: 'private' });
    const savedWrapper = (await record('private-wrapper').get()).data()!;
    assert.equal(savedWrapper.verbatim, true); assert.equal(savedWrapper.postText, sensitive);
    assert.equal('postingId' in savedWrapper, false); assert.equal('vacancyId' in savedWrapper, false);
    assert.deepEqual(await recordForward(deps, textInput('whitespace', WRAPPED.replace(/ /g, '  '))), { ok: true, status: 'private' });
    assert.equal((await record('whitespace').get()).data()?.verbatim, true);
    assert.equal(await poolSize(), 0);
    assert.deepEqual(await recordForward(deps, image), { ok: true, status: 'private' });
    const savedImage = (await record('image').get()).data()!;
    assert.equal(savedImage.kind, 'image'); assert.equal(savedImage.fileId, image.file.fileId);
    assert.equal(savedImage.status, 'private'); assert.equal(savedImage.verbatim, false); assert.ok(savedImage.disposition); assert.equal(await poolSize(), 0);
    const imageRequest = provider.calls.at(-1)!;
    assert.equal(imageRequest.label, 'sanad.forward-screenshot'); assert.equal(imageRequest.dataClass, 'customer');
    assert.deepEqual(imageRequest.images, [{ mimeType: 'image/png', base64: 'AQID' }]);
    const feeImage = fakeProvider({ isJobPost: true, postText: FEE });
    // A fee screenshot is refused too (and, like every screenshot, never pooled).
    assert.deepEqual(await recordForward({ ...deps, providers: [feeImage] }, { ...image, inboundId: 'fee-image' }), { ok: true, status: 'rejected' });
    assert.equal((await record('fee-image').get()).data()?.disposition, 'drop'); assert.equal(await poolSize(), 0);
    const reads = fileReads;
    assert.deepEqual(await recordForward({ ...deps, providers: [], readFile: async () => { throw new Error(); } }, image), { ok: true, status: 'private' });
    assert.equal(fileReads, reads);

    const budget = { ...provider, async structured() { throw new SanadBudgetDenied('test'); } };
    for (const [id, providers] of [
      ['budget', [budget]], ['no-provider', []], ['unavailable', [fakeProvider(NO_ANSWER)]],
      ['invalid', [fakeProvider({ isJobPost: true, postText: 42 })]],
      ['oversized', [fakeProvider({ isJobPost: true, postText: 'x'.repeat(12_001) })]],
      ['not-job', [fakeProvider({ isJobPost: false, postText: '' })]],
    ] as const) {
      assert.deepEqual(await recordForward({ ...deps, providers }, textInput(id)), { ok: false });
      assert.equal((await record(id).get()).exists, false);
    }
    assert.deepEqual(await recordForward({ ...deps, readFile: async () => null }, { ...image, inboundId: 'missing-file' }), { ok: false });
    assert.equal((await record('missing-file').get()).exists, false);
    assert.deepEqual(await recordForward(deps, { ...image, inboundId: 'bad-mime', file: { ...image.file, mimeType: 'application/pdf' } }), { ok: false });
    assert.equal((await record('bad-mime').get()).exists, false);
    assert.equal(await poolSize(), 0);

    // Service wiring always selects the paid providers and enforces subject-bound file reads.
    const pools: string[] = [], noJob = fakeProvider({ isJobPost: false, postText: '' });
    const file = await storeFile({ db, store: blobStore }, { kind: 'cv', subjectKey: conv.subjectId,
      bytes: Uint8Array.of(1, 2, 3), contentType: 'image/png' });
    assert.ok(file.fileId);
    const services = buildFunnelServices({ db, blobStore, env, nowMs: NOW, convId: deps.convId, numberHash: deps.numberHash,
      subjectId: conv.subjectId, search: null, moderatorActive: async () => true,
      llm: { providersFor: pool => { pools.push(pool); return [noJob]; }, transcribersFor: () => [] } });
    assert.deepEqual(await services.recordForward(textInput('service-text')), { ok: false });
    assert.deepEqual(await services.recordForward({ ...image, inboundId: 'service-image', file: { ...image.file, fileId: file.fileId } }), { ok: false });
    assert.deepEqual(pools, ['paid', 'paid']); assert.equal(noJob.calls.length, 2);
    assert.equal(noJob.calls[1].images?.[0].base64, 'AQID');
    const foreign = buildFunnelServices({ db, blobStore, env, nowMs: NOW, convId: deps.convId, numberHash: deps.numberHash,
      subjectId: 'another-subject', search: null, moderatorActive: async () => true,
      llm: { providersFor: () => [noJob], transcribersFor: () => [] } });
    assert.deepEqual(await foreign.recordForward({ ...image, inboundId: 'foreign-file', file: { ...image.file, fileId: file.fileId } }), { ok: false });
    assert.equal(noJob.calls.length, 2, 'a foreign subject file never reaches the provider');

    // Pagination and erasure cutoff are tested without composite indexes. Private wrapper data is deleted.
    const requestAt = NOW + 100;
    const erasedId = conversationIdFor('sim', 'erased-forward', env);
    await ensureConversation(db, { convId: erasedId, transport: 'sim', numberHash: 'erased-hash', nowMs: NOW });
    assert.deepEqual(await recordForward({ ...deps, convId: erasedId }, textInput('erased-private')), { ok: true, status: 'private' });
    const erase = await runFunnelTurn({ db, blobStore, env, nowMs: requestAt, runtime: { enabled: true, killed: false, dryRun: true } },
      { transport: 'sim', chatKey: 'erased-forward', numberKey: 'erased-forward',
        input: { kind: 'inbound', adLead: false, message: { id: 'erase', atMs: requestAt, kind: 'text', text: 'امسح بياناتي', file: null } } });
    assert.equal(erase.status, 'ok');
    for (const target of [deps.convId, erasedId]) {
      const batch = db.batch();
      for (let i = 0; i < 405; i++) batch.set(db.collection(SANAD_FORWARDS_COLLECTION).doc(`${target}_extra-${i}`),
        { convId: target, atMs: requestAt - 1, postText: 'private fixture' });
      await batch.commit();
    }
    const freshRef = db.collection(SANAD_FORWARDS_COLLECTION).doc(`${erasedId}_fresh`);
    await freshRef.create({ convId: erasedId, atMs: requestAt + 1, postText: 'new private fixture' });
    const summary = await runSanadPurge({ db, blobStore }, requestAt + 2);
    assert.equal(summary.errors, 0); assert.equal(summary.retention, 1); assert.equal(summary.erasure, 1);
    assert.equal((await db.collection(SANAD_FORWARDS_COLLECTION).where('convId', '==', deps.convId).get()).size, 0);
    assert.equal((await db.collection(SANAD_FORWARDS_COLLECTION).where('convId', '==', erasedId).get()).size, 1);
    assert.equal((await freshRef.get()).exists, true); assert.equal(await poolSize(), 0);
    assert.equal((await record('private-wrapper').get()).exists, false);
    assert.equal((await db.collection(COL.vacancies).get()).size, 0);
    assert.equal(await readFileForSubject({ db, store: blobStore }, file.fileId, conv.subjectId), null);
    await resetSimConversation(db, blobStore, erasedId);
    assert.equal((await freshRef.get()).exists, false);
    // Round 2 (N2): a failed turn's upload cleanup keeps a screenshot that a committed forward references.
    const owned = await storeFile({ db, store: blobStore }, { kind: 'image', subjectKey: 'subject-n2-test', bytes: Uint8Array.of(9, 9), contentType: 'image/png' });
    const loose = await storeFile({ db, store: blobStore }, { kind: 'image', subjectKey: 'subject-n2-test', bytes: Uint8Array.of(8, 8), contentType: 'image/png' });
    if (!owned.fileId || !loose.fileId) throw new Error('store failed');
    await db.collection(SANAD_FORWARDS_COLLECTION).doc('sim_n2_inbound-1').create({ convId: 'sim_n2', fileId: owned.fileId, status: 'private', atMs: NOW });
    assert.equal(await purgeUnownedSimUpload({ db, blobStore }, { convId: 'sim_n2', inboundId: 'inbound-1', fileId: owned.fileId }), 'kept');
    assert.equal((await db.doc(`sanad_files/${owned.fileId}`).get()).data()?.status, 'active');
    assert.equal(await purgeUnownedSimUpload({ db, blobStore }, { convId: 'sim_n2', inboundId: 'inbound-2', fileId: loose.fileId }), 'purged');
    assert.equal((await db.doc(`sanad_files/${loose.fileId}`).get()).data()?.status, 'purged');
    sanadLog.info('test', 'Passed private forward intake, wrapper isolation, screenshots, dedup, paid wiring and purge');
  } finally {
    for (const collection of await db.listCollections()) await db.recursiveDelete(collection);
    await deleteApp(app);
  }
}
main().catch(() => { sanadLog.error('test', 'Funnel forwards emulator suite failed'); process.exitCode = 1; });
