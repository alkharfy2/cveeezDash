import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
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
import { normalizeKeyText } from '../sanad/jobs/fingerprint';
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
    assert.deepEqual(await recordForward(deps, textInput('pooled')), { ok: true, status: 'pooled' });
    assert.equal(mxCalls, 1); assert.equal(provider.calls.length, 1);
    const request = provider.calls[0];
    assert.equal(request.label, 'sanad.forward-extract'); assert.equal(request.dataClass, 'customer');
    assert.equal(request.maxTokens, 3000); assert.equal(request.user, `<<<MESSAGE>>>\n${WRAPPED}\n<<<END>>>`);
    assert.equal(request.jsonSchema?.additionalProperties, false);
    assert.deepEqual(request.jsonSchema?.required, ['isJobPost', 'postText']);
    const postings = await db.collection(COL.postings).get(); assert.equal(postings.size, 1);
    const posting = postings.docs[0].data();
    assert.equal(posting.source, 'forward'); assert.equal(posting.description, POST);
    assert.equal(posting.sourceJobId, createHash('sha256').update(normalizeKeyText(POST)).digest('hex').slice(0, 32));
    assert.equal(posting.earliestMs, null); assert.ok(posting.reasons.includes('not_fresh'));
    assert.equal(posting.description.includes('شوف دي'), false); assert.equal(posting.description.includes('ابعتهالي'), false);
    assert.equal('convId' in posting, false); assert.equal('numberHash' in posting, false);
    assert.equal((await db.collection(COL.vacancies).get()).size, 1);
    const pooled = (await record('pooled').get()).data()!;
    assert.equal(pooled.status, 'pooled'); assert.equal(pooled.postText, POST);
    assert.equal(pooled.postingId, postings.docs[0].id); assert.equal(pooled.vacancyId, posting.vacancyId);
    assert.equal(pooled.numberHash, deps.numberHash); assert.equal(pooled.kind, 'text'); assert.equal(pooled.atMs, NOW);
    // A retry returns the persisted decision without spending, reading a file or changing the pool.
    assert.deepEqual(await recordForward({ ...deps, providers: [] }, textInput('pooled', 'different retry')), { ok: true, status: 'pooled' });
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
      assert.equal(p.calls.length, 1); assert.equal(await poolSize(), 1);
      const saved = (await record(id).get()).data()!;
      assert.equal(saved.status, status); assert.equal(saved.postText, postText);
      assert.equal('postingId' in saved, false); assert.equal('vacancyId' in saved, false);
      if (id === 'fee') { assert.equal(saved.disposition, 'drop'); assert.ok(saved.reasons.includes('fee_request')); }
    }
    // Only whitespace differences are allowed, never case, letters or address changes.
    assert.deepEqual(await recordForward(deps, textInput('whitespace', WRAPPED.replace(/ /g, '  '))), { ok: true, status: 'pooled' });
    assert.equal(await poolSize(), 1);
    assert.deepEqual(await recordForward(deps, image), { ok: true, status: 'private' });
    const savedImage = (await record('image').get()).data()!;
    assert.equal(savedImage.kind, 'image'); assert.equal(savedImage.fileId, image.file.fileId);
    assert.equal(savedImage.status, 'private'); assert.ok(savedImage.disposition); assert.equal(await poolSize(), 1);
    const imageRequest = provider.calls.at(-1)!;
    assert.equal(imageRequest.label, 'sanad.forward-screenshot'); assert.equal(imageRequest.dataClass, 'customer');
    assert.deepEqual(imageRequest.images, [{ mimeType: 'image/png', base64: 'AQID' }]);
    const feeImage = fakeProvider({ isJobPost: true, postText: FEE });
    // A fee screenshot is refused too (and, like every screenshot, never pooled).
    assert.deepEqual(await recordForward({ ...deps, providers: [feeImage] }, { ...image, inboundId: 'fee-image' }), { ok: true, status: 'rejected' });
    assert.equal((await record('fee-image').get()).data()?.disposition, 'drop'); assert.equal(await poolSize(), 1);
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
    assert.equal(await poolSize(), 1);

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

    // Pagination and erasure cutoff are tested without composite indexes. Public postings survive.
    const requestAt = NOW + 100;
    const erasedId = conversationIdFor('sim', 'erased-forward', env);
    await ensureConversation(db, { convId: erasedId, transport: 'sim', numberHash: 'erased-hash', nowMs: NOW });
    assert.deepEqual(await recordForward({ ...deps, convId: erasedId }, textInput('erased-pooled')), { ok: true, status: 'pooled' });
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
    assert.equal((await freshRef.get()).exists, true); assert.equal(await poolSize(), 1);
    assert.equal((await db.collection(COL.vacancies).get()).size, 1);
    assert.equal(await readFileForSubject({ db, store: blobStore }, file.fileId, conv.subjectId), null);
    await resetSimConversation(db, blobStore, erasedId);
    assert.equal((await freshRef.get()).exists, false);
    sanadLog.info('test', 'Passed private forward intake, verbatim pooling, screenshots, dedup, paid wiring and purge');
  } finally {
    for (const collection of await db.listCollections()) await db.recursiveDelete(collection);
    await deleteApp(app);
  }
}
main().catch(() => { sanadLog.error('test', 'Funnel forwards emulator suite failed'); process.exitCode = 1; });
