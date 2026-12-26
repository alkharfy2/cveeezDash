import './sanad-test-guard';
import { passingReviewGate } from './sanad-cv-review-helpers';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { fakeProvider } from '../sanad/llm/fake';
import type { SanadStructuredRequest } from '../sanad/llm/types';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { MAX_FILE_BYTES, readFileForSubject, SANAD_FILE_SUBJECTS_COLLECTION } from '../sanad/storage/files';
import { runFunnelTurn, storeInboundFile, resetSimConversation, type FunnelTurnDeps } from '../sanad/funnel/runner';
import { conversationIdFor, numberHashFor, simChatKey, simNumberKey } from '../sanad/funnel/ids';
import { acquireLease, commitTurn, conversationRef, ensureConversation, readTranscript, releaseLease,
  StaleFunnelLease, validateInboundId } from '../sanad/funnel/store';
import { SYNTHETIC_CVS } from '../sanad/funnel/fixtures';
import { initialFunnelState } from '../sanad/funnel/engine';
import * as copy from '../sanad/funnel/copy';
import { dispatchSanadOutbox } from '../sanad/gateway/dispatch';
import { buildFunnelServices } from '../sanad/funnel/services';
import { markPreviewUsed, claimExtractionAttempt } from '../sanad/funnel/preview-claim';
import { type CvExtractionRaw } from '../sanad/funnel/extract';
import type { FunnelTurnRequest } from '../sanad/funnel/runner';
import type { InboundMessage, FunnelInput, OnboardingStep } from '../sanad/funnel/types';
import { COL } from '../sanad/jobs/store';
import { sanadLog } from '../sanad/redact';
import { DOCX_MIME } from '../sanad/funnel/docx-text';
import { tinyDocx, tinyPdf, tinyWav } from './sanad-funnel-fixtures';
import { boundedSimBody, ownSimConversation, simLabel, SIM_MAX_UPLOAD_BYTES, SimPayloadTooLarge, simTranscriptView, simStateView, simReplyView } from '../sanad/funnel/sim-api';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { readMaster } from '../sanad/cv/store';
import { verifyFileToken } from '../sanad/storage/links';

const NOW = Date.parse('2026-11-22T12:00:00Z');
const raw: CvExtractionRaw = {
  isCv: true, track: 'accounting', roleIds: ['acc_cost'], years: 5, cityText: 'مدينة نصر',
  gender: 'male', militaryStatus: null, nationality: null, certificates: [], skills: ['sap', 'excel'],
  currentEmployer: null, summaryAr: 'محاسب تكاليف تجريبي بخبرة خمس سنين',
  facts: [{ type: 'role', valueAr: 'محاسب تكاليف' }, { type: 'skill', valueAr: 'SAP وExcel' }],
};
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    sanadLog.info('test', 'Skipped funnel flow: FIRESTORE_EMULATOR_HOST not set'); return;
  }
  const projectId = `demo-sanad-funnel-${randomUUID().slice(0, 8)}`;
  const app = initializeApp({ projectId }, projectId), db = getFirestore(app);
  const pdfMaster = { isCv: true, activities: [], name: 'Accountant with five years of experience', headline: null, summary: [],
    contact: { email: null, phone: null, location: null, links: [] }, experiences: [], education: [], certifications: [],
    courses: [], skills: [], languages: [], projects: [] };
  const blobStore = memoryBlobStore(), provider = fakeProvider((req: SanadStructuredRequest<unknown>) => {
    if (req.label === 'sanad.master-extract') return MASTER_CV_FIXTURES.find(f => req.user.includes(f.golden.name!))?.golden ?? pdfMaster;
    if (req.label === 'sanad.master-correct') return { ops: [{ op: 'replace', clauseId: 'c1', text: 'Synthetic Reviewed' }] };
    return raw;
  });
  const env = { NODE_ENV: 'test', SANAD_ID_PEPPER: 'funnel-test-only-'.repeat(3),
    SANAD_FILE_LINK_KEY: Buffer.alloc(32, 7).toString('base64') };
  const runtime = { enabled: true, killed: false, dryRun: true };
  const deps: FunnelTurnDeps = { db, blobStore, env, runtime, search: null,
    gate: passingReviewGate,
    renderMaster: async (_master, opts) => { assert(opts.years === 5 || opts.years === null); assert.equal(opts.nowMs, clock); return { pdf: tinyPdf(), pages: 1 }; },
    llm: { providersFor: () => [provider], transcribersFor: () => [] } };
  let clock = NOW, counter = 0;
  const staffUid = 'staff-test';
  function request(label: string, input: FunnelInput, synthetic = false): FunnelTurnRequest {
    return { transport: 'sim', chatKey: simChatKey(staffUid, label), numberKey: simNumberKey(staffUid, label),
      input, synthetic, sim: { staffUid, label } };
  }
  function inbound(text: string, patch: Partial<InboundMessage> = {}): FunnelInput {
    return { kind: 'inbound', message: { id: `message-${++counter}`, atMs: ++clock, kind: 'text', text, file: null, ...patch }, adLead: false };
  }
  async function send(label: string, text: string, patch: Partial<InboundMessage> = {}, synthetic = false) {
    const input = inbound(text, patch);
    const result = await runFunnelTurn({ ...deps, nowMs: clock }, request(label, input, synthetic));
    assert.equal(result.status, 'ok'); if (result.status !== 'ok') throw new Error('Turn did not complete');
    return result;
  }
  const convId = conversationIdFor('sim', simChatKey(staffUid, 'main'), env);
  try {
    assert.deepEqual(await runFunnelTurn({ ...deps, runtime: { ...runtime, enabled: false } }, request('disabled', inbound('hello'))), { status: 'disabled' });
    assert.equal((await db.listCollections()).length, 0, 'disabled runner writes no documents');
    const batch = db.batch();
    for (let i = 0; i < 3; i++) {
      batch.set(db.doc(`${COL.vacancies}/vacancy_${i}`), {
        title: 'محاسب تكاليف', roleId: 'acc_cost', governorate: 'cairo', metro: 'greater_cairo', seniority: 'mid_3_5',
        earliestMs: NOW - (i + 1) * 3600000, lastSeenMs: NOW, eligible: true, eligibleEmail: i !== 1, eligibleKit: i === 1,
        ambiguousIdentity: false, employerId: `test_${i}`, employerNameKeys: [`test employer ${i}`], nonEgypt: false, placeConflict: false,
        requirements: { version: 'req-v1', source: 'code', gender: null, militaryRequired: false, nationalities: null,
          minYears: 3, maxYears: 7, certificates: [], preferredCertificates: [], residency: null, other: [], conflicts: [] },
        skills: ['excel', 'sap'], members: { [`posting_${i}`]: { disposition: i === 1 ? 'kit' : 'email_auto' } },
      });
      batch.set(db.doc(`${COL.postings}/posting_${i}`), { channel: i === 1 ? 'site' : 'email',
        disposition: i === 1 ? 'kit' : 'email_auto', applyUrl: i === 1 ? 'https://careers.synthetic.test/apply' : null,
        applyEmail: i === 1 ? null : `hr${i}@synthetic.test`, employerName: 'شركة وهمية', confidential: false });
    }
    await batch.commit();
    let result = await send('main', 'السلام عليكم');
    assert.equal(result.state.stage, 'routing'); assert.ok((result.replies[0].kind === 'text' ? result.replies[0].text : result.replies[0].caption).includes('بدوّر على شغل'));
    const before = (await conversationRef(db, convId).get()).data()!;
    assert.ok(await ownSimConversation(db, convId, staffUid));
    assert.equal(await ownSimConversation(db, convId, 'another-staff'), null);
    assert.equal(simLabel('  تجربة ١ -_  '), 'تجربة ١ -_');
    for (const label of ['', 'x/y', 'x.y', 'x'.repeat(41)]) assert.equal(simLabel(label), null);
    let bodyReads = 0;
    const oversizedStream = new ReadableStream<Uint8Array>({ pull(controller) {
      bodyReads++;
      controller.enqueue(new Uint8Array(1024 * 1024));
    } }, { highWaterMark: 0 });
    // Response gives us a chunked Request-shaped body without buffering the entire fake upload.
    const streamed = new Response(oversizedStream);
    await assert.rejects(boundedSimBody(streamed as unknown as Request), SimPayloadTooLarge);
    assert.equal(bodyReads, 11, 'chunked oversized upload stops at the bounded envelope');
    await assert.rejects(boundedSimBody(new Request('http://localhost/sim', { method: 'POST',
      headers: { 'content-length': String(SIM_MAX_UPLOAD_BYTES + 65537) } })), SimPayloadTooLarge);
    const stored = await storeInboundFile(deps, { convId, subjectId: before.subjectId, bytes: tinyPdf(), mimeType: 'application/pdf' });
    assert.equal(stored.kind, 'pdf'); assert.equal(stored.file?.pages, 1); assert.ok(stored.file?.fileId);
    result = await send('main', '', stored);
    assert.equal(provider.calls.length, 0); assert.equal(result.state.cvParts.length, 1);
    assert.equal((await db.doc(`sanad_files/${stored.file!.fileId}`).get()).data()?.status, 'active');
    const fivePages = await storeInboundFile(deps, { convId, subjectId: before.subjectId, bytes: tinyPdf(5), mimeType: 'application/pdf' });
    assert.equal(fivePages.file?.pages, 5);
    assert.equal((await db.doc(`sanad_files/${fivePages.file!.fileId}`).get()).data()?.status, 'active');
    result = await send('main', '', fivePages);
    assert.equal((await db.doc(`sanad_files/${fivePages.file!.fileId}`).get()).data()?.status, 'purged');
    assert.equal(provider.calls.length, 0, 'rejected PDF never reaches a provider');
    assert.equal(result.state.cvParts.length, 1, 'the earlier accepted PDF remains pending');
    result = await send('main', '1'); assert.equal(result.state.stage, 'consent');
    result = await send('main', 'موافق'); assert.equal(result.state.stage, 'card'); assert.equal(provider.calls.length, 1);
    assert.equal(provider.calls[0].dataClass, 'customer'); assert.equal(provider.calls[0].documents?.length, 1);
    assert.ok(result.state.profile?.facts.every(f => !f.confirmed));
    result = await send('main', '1'); assert.equal(result.state.stage, 'paywall');
    assert.ok(result.state.profile?.facts.every(f => f.confirmed));
    assert.equal(result.state.preview?.vacancyIds.length, 3);
    const previewText = result.replies.map(r => r.kind === 'text' ? r.text : r.caption).join('\n');
    assert.equal((previewText.match(/https:\/\/careers\.synthetic\.test\/apply/g) ?? []).length, 1);
    assert.equal(previewText.includes('@synthetic.test'), false); assert.ok(previewText.includes('تحب تشترك'));
    const numberHash = numberHashFor(simNumberKey(staffUid, 'main'), env);
    assert.equal((await db.doc(`sanad_previews/${numberHash}`).get()).data()?.status, 'shown');
    result = await send('main', 'اشترك'); assert.equal(result.state.owner, 'human'); assert.equal(result.handoff?.priority, 'high');
    const handoffs = await db.collection('sanad_handoffs').where('convId', '==', convId).get();
    assert.equal(handoffs.size, 1); assert.equal(handoffs.docs[0].data().status, 'pending');
    result = await send('main', 'أي رسالة'); assert.equal(result.replies.length, 0);
    const activated = await runFunnelTurn({ ...deps, nowMs: ++clock }, request('main', { kind: 'activated', activationId: 'sim-test', by: staffUid, atMs: clock }));
    assert.equal(activated.status, 'ok'); if (activated.status !== 'ok') throw new Error();
    assert.equal(activated.state.stage, 'onboarding');
    let state = activated.state;
    const answers: Record<OnboardingStep, string> = { residency: 'مدينة نصر القاهرة', restrict: '1', military: '2', notice: '1',
      salary: '15000', current_employer: 'لا', excluded: 'لا', apply_consent: 'موافق' };
    for (let i = 0; state.stage === 'onboarding' && i < 10; i++) {
      result = await send('main', answers[state.onboarding!.step]); state = result.state;
    }
    assert.equal(state.stage, 'cv_review'); assert.equal(state.master?.status, 'awaiting');
    // Phase M (owner 1-أ/3-أ): the first master starts the completion interview; «كفاية كده» renders it as is.
    assert.deepEqual(result.replies.map(reply => reply.kind), ['text']); assert.ok(state.master?.interview);
    assert.ok(result.replies[0].kind === 'text' && result.replies[0].text.startsWith(copy.INTERVIEW_INTRO));
    result = await send('main', 'كفاية كده'); state = result.state;
    assert.equal(state.master?.interview, undefined); assert.equal(state.master?.interviewDone, true);
    assert.deepEqual(result.replies.map(reply => reply.kind), ['document', 'text']);
    const review = simReplyView(result.replies, env, clock)[0]; assert.equal(review.kind, 'document');
    assert(!('fileId' in review));
    result = await send('main', '2'); assert.equal(result.state.master?.status, 'editing');
    result = await send('main', 'الاسم الصحيح Synthetic Reviewed'); assert.equal(result.state.master?.version, 2);
    assert.equal(provider.calls.at(-1)?.dataClass, 'customer');
    result = await send('main', '1'); state = result.state;
    assert.equal(state.stage, 'active'); assert.equal(state.lastGenuineInboundMs, clock);
    const approvedMaster = await readMaster(db, convId); assert.equal(approvedMaster?.status, 'approved');
    assert.equal(approvedMaster?.approval?.hash, state.master?.hash);
    assert.deepEqual(approvedMaster?.history.map(h => h.origin), ['extracted', 'customer_edit']);
    const consents = await db.collection('sanad_consents').where('convId', '==', convId).get();
    assert.equal(consents.size, 2); assert.deepEqual(consents.docs.map(d => d.data().kind).sort(), ['apply', 'processing']);
    let transcript = await readTranscript(db, convId);
    const view = simTranscriptView(transcript, env, clock), document = view.find(entry => entry.kind === 'document')!;
    assert(document.fileUrl); assert(!('fileId' in document));
    assert.equal(verifyFileToken(document.fileUrl.split('/').at(-1)!, env, clock)?.audience, 'staff');
    assert.equal(verifyFileToken(document.fileUrl.split('/').at(-1)!, env, clock + 300_000), null);
    // MS-4: the raw CV parts leave the state once the master is approved.
    assert.equal(state.cvSource, null); assert.equal(simStateView(state).cvSource, null);
    assert.deepEqual(transcript.map(m => m.seq), transcript.map((_, i) => i + 1));
    const eventDocs = await db.collection('sanad_funnel_events').where('convId', '==', convId).get();
    const events = eventDocs.docs.map(d => d.data()).sort((a, b) => a.atMs - b.atMs || a.turnSeq - b.turnSeq || a.eventIndex - b.eventIndex);
    const names = events.map(e => e.name);
    const expected = ['started', 'routing_asked', 'routed_job', 'consent_asked', 'consent_granted', 'cv_received', 'card_shown',
      'card_confirmed', 'preview_shown', 'pitch_sent', 'handoff', 'subscribe_requested', 'activated', 'apply_consent_granted', 'onboarding_done',
      'interview_started', 'interview_prompt', 'interview_done', 'master_thin', 'master_sent',
      'master_thin', 'master_edited', 'master_approved']; // master_thin marks every sent version that still misses core sections
    assert.deepEqual(names, expected);
    const duplicateInput = inbound('شكرا');
    const duplicateRequest = request('main', duplicateInput);
    assert.equal((await runFunnelTurn({ ...deps, nowMs: clock }, duplicateRequest)).status, 'ok');
    const count = (await readTranscript(db, convId)).length;
    const lastInbound = (await conversationRef(db, convId).get()).data()?.state.lastGenuineInboundMs;
    assert.equal((await runFunnelTurn({ ...deps, nowMs: ++clock }, duplicateRequest)).status, 'duplicate');
    assert.equal((await readTranscript(db, convId)).length, count);
    assert.equal((await conversationRef(db, convId).get()).data()?.state.lastGenuineInboundMs, lastInbound);

    // Another label of the same staff member is an independent number and gets its own preview.
    const opening = await send('second', 'بدور على شغل', {}, true);
    assert.equal(opening.state.stage, 'job_search');
    const calls = provider.calls.length;
    const suggestions = await send('second', 'محاسب تكاليف من القاهرة');
    assert.equal(suggestions.state.consent, null); assert.equal(suggestions.state.preview, null);
    assert.equal(provider.calls.length, calls);
    const listings = suggestions.replies.map(r => r.kind === 'text' ? r.text : r.caption).join('\n');
    assert.equal(listings.match(/محاسب تكاليف/g)?.length, 3);
    assert.ok(listings.includes('القاهرة') && !listings.replaceAll(copy.PRIVACY_URL, '').includes('https') && !listings.includes('@'));
    // The consent question is already on the screen under the list: its two choices again, not the whole notice.
    { const again = await send('second', 'كمل'); assert.equal(again.state.stage, 'job_search'); assert.equal(again.replies.map(r => r.kind === 'text' ? r.text : r.caption).join('\n'), copy.CONSENT_REASK); }
    await send('second', 'موافق', {}, false);
    result = await send('second', SYNTHETIC_CVS[0].text); assert.equal(result.state.synthetic, true, 'creation fixes synthetic mode');
    assert.equal(provider.calls.at(-1)?.dataClass, 'public');
    result = await send('second', '1'); assert.equal(result.state.preview?.status, 'shown');
    assert.notEqual(result.convId, convId);

    // The I-T1 fixtures are available in the simulator and build a full master, with no Chromium.
    await send('full-master', 'بدور على شغل', {}, true); await send('full-master', 'كمل'); await send('full-master', 'موافق');
    await send('full-master', MASTER_CV_FIXTURES[0].text); await send('full-master', '1');
    const fullActivation = await runFunnelTurn({ ...deps, nowMs: ++clock }, request('full-master',
      { kind: 'activated', activationId: 'full', by: staffUid, atMs: clock }));
    assert.equal(fullActivation.status, 'ok');
    if (fullActivation.status !== 'ok') throw new Error();
    let fullState = fullActivation.state;
    for (let i = 0; fullState.stage === 'onboarding' && i < 10; i++) fullState = (await send('full-master', answers[fullState.onboarding!.step])).state;
    assert.equal(fullState.stage, 'cv_review'); assert.ok(fullState.master?.interview);
    assert.equal(provider.calls.at(-1)?.dataClass, 'public');
    // A new CV mid-interview would be read as the current answer, so the interview ends first.
    fullState = (await send('full-master', 'كفاية كده')).state; assert.equal(fullState.master?.interviewDone, true);
    const fullId = fullActivation.convId, fullMaster = await readMaster(db, fullId);
    assert(fullMaster!.current.sections.experiences.length > 1);
    assert.equal((await send('full-master', MASTER_CV_FIXTURES[2].text)).state.stage, 'card');
    assert.equal((await send('full-master', '1')).state.stage, 'cv_review');
    assert.deepEqual((await readMaster(db, fullId))!.history.map(h => h.origin), ['extracted', 'extracted']);
    await send('full-master', '2'); await send('full-master', 'الاسم الصحيح Synthetic Reviewed');
    assert.equal((await send('full-master', '1')).state.stage, 'active', 'full master approves');
    assert.equal((await readMaster(db, fullId))?.status, 'approved');
    assert.deepEqual((await readMaster(db, fullId))!.history.map(h => h.origin), ['extracted', 'extracted', 'customer_edit']);
    await resetSimConversation(db, blobStore, fullId);
    // The runner migrates v1 additively instead of losing consent/preview or starting again.
    const legacyRef = conversationRef(db, result.convId), legacy = (await legacyRef.get()).data()!.state;
    delete legacy.cvSource; delete legacy.master; legacy.version = 1;
    await legacyRef.update({ state: legacy });
    const migrated = await send('second', 'شكرا');
    assert.equal(migrated.state.version, 2); assert.equal(migrated.state.cvSource, null); assert.equal(migrated.state.master, null);
    assert.deepEqual(migrated.state.consent, legacy.consent); assert.deepEqual(migrated.state.preview, legacy.preview);
    const recovered = await runFunnelTurn({ ...deps, nowMs: ++clock }, request('second',
      { kind: 'activated', activationId: 'recover-source', by: staffUid, atMs: clock }));
    assert.equal(recovered.status, 'ok'); if (recovered.status !== 'ok') throw new Error();
    let recoveredState = recovered.state;
    for (let i = 0; recoveredState.stage === 'onboarding' && i < 10; i++) recoveredState = (await send('second', answers[recoveredState.onboarding!.step])).state;
    assert.equal(recoveredState.stage, 'awaiting_cv');
    recoveredState = (await send('second', MASTER_CV_FIXTURES[0].text)).state;
    assert.equal(recoveredState.stage, 'cv_review', 'source recovery builds in the extraction turn');
    assert.ok(recoveredState.master?.interview, 'a recovered source also gets the completion interview');
    assert.equal((await send('second', 'كفاية كده')).state.master?.interviewDone, true);
    assert.equal((await send('second', '1')).state.stage, 'active', 'recovered master approves');
    await resetSimConversation(db, blobStore, migrated.convId);

    // Hold an actual provider call open so the second runner deterministically observes the lease.
    await send('race', 'بدور على شغل', {}, true); await send('race', 'كمل'); await send('race', 'موافق');
    const entered = deferred(), finish = deferred();
    const blocking = { ...provider, async structured(req: Parameters<typeof provider.structured>[0]) {
      entered.resolve(); await finish.promise; return provider.structured(req);
    } };
    const raceDeps = { ...deps, nowMs: ++clock, llm: { providersFor: () => [blocking], transcribersFor: () => [] } };
    const one = runFunnelTurn(raceDeps, request('race', inbound(SYNTHETIC_CVS[0].text)));
    await entered.promise;
    let two;
    try { two = await runFunnelTurn(raceDeps, request('race', inbound('شكرا'))); }
    finally { finish.resolve(); }
    assert.deepEqual([(await one).status, two.status], ['ok', 'busy']);

    // Validation and stale leases fail before a stale writer can commit anything.
    for (const id of ['', '/', 'a/b', 'x'.repeat(129)]) assert.throws(() => validateInboundId(id));
    const leaseId = conversationIdFor('sim', 'lease-test', env);
    await ensureConversation(db, { convId: leaseId, transport: 'sim', numberHash: 'x'.repeat(32), nowMs: NOW });
    assert.equal((await acquireLease(db, leaseId, 'old', NOW, 1)).ok, true);
    assert.equal((await acquireLease(db, leaseId, 'new', NOW + 2)).ok, true);
    assert.equal((await conversationRef(db, leaseId).get()).data()?.lease.untilMs, NOW + 2 + 600_000);
    assert.equal((await acquireLease(db, leaseId, 'too-soon', NOW + 2 + 599_999)).ok, false);
    await releaseLease(db, leaseId, 'old');
    assert.equal((await conversationRef(db, leaseId).get()).data()?.lease.owner, 'new');
    await assert.rejects(commitTurn(db, { convId: leaseId, owner: 'old', nowMs: NOW + 3,
      state: initialFunnelState({ nowMs: NOW }), transcript: [], inboundId: null, consents: [], handoff: null, events: [], rotateSubject: false }), StaleFunnelLease);

    const puts = blobStore.calls.put.length;
    assert.deepEqual(await storeInboundFile(deps, { convId, subjectId: before.subjectId, bytes: new Uint8Array(MAX_FILE_BYTES + 1), mimeType: 'image/png' }),
      { kind: 'image', file: { fileId: '', mimeType: 'image/png', bytes: MAX_FILE_BYTES + 1 } });
    assert.deepEqual(await storeInboundFile(deps, { convId, subjectId: before.subjectId, bytes: tinyPdf(), mimeType: 'application/msword' }), { kind: 'file', file: null });
    assert.equal(blobStore.calls.put.length, puts);
    const voice = await storeInboundFile(deps, { convId, subjectId: before.subjectId, bytes: tinyWav(), mimeType: 'audio/wav' });
    assert.equal(voice.kind, 'voice'); assert.ok(voice.file?.durationBoundSec);
    const services = buildFunnelServices({ db, blobStore, env, nowMs: clock, convId, numberHash, subjectId: before.subjectId,
      moderatorActive: async () => true, llm: deps.llm, search: null });
    assert.deepEqual(await services.transcribe(voice.file!, { pool: 'free' }), { ok: false, error: 'no_provider' });
    const { DEFAULT_SANAD_PLANS, priceTextAr } = await import('../sanad/plans/config');
    await db.doc('sanad_config/plans').set(DEFAULT_SANAD_PLANS);
    assert.equal(await services.priceTextAr('accounting'), null);
    assert.equal(await services.priceTextAr('engineering'), priceTextAr(DEFAULT_SANAD_PLANS, 'engineering'));

    // G2: a moderator retains an erased conversation while files and the subject are revoked.
    {
      const label = 'human-erasure'; const handed = await send(label, 'عايز اعمل CV');
      assert.equal(handed.state.owner, 'human'); const handoff = handed.state.handoff;
      const ref = conversationRef(db, handed.convId); const oldSubject = (await ref.get()).data()!.subjectId;
      const upload = await storeInboundFile(deps, { convId: handed.convId, subjectId: oldSubject, bytes: tinyPdf(), mimeType: 'application/pdf' });
      await send(label, '', upload);
      const erased = await send(label, 'امسح بياناتي');
      assert.equal(erased.state.stage, 'erased'); assert.equal(erased.state.owner, 'human');
      assert.deepEqual(erased.state.handoff, handoff); assert.equal((erased.replies[0].kind === 'text' ? erased.replies[0].text : erased.replies[0].caption), copy.ERASED);
      assert.notEqual((await ref.get()).data()!.subjectId, oldSubject);
      assert.equal((await db.doc(`sanad_files/${upload.file!.fileId}`).get()).data()?.status, 'revoked');
      assert.equal(await readFileForSubject({ db, store: blobStore }, upload.file!.fileId, oldSubject), null);
      const after = await send(label, 'بدور على شغل');
      assert.deepEqual(after.replies, []); assert.equal(after.state.stage, 'erased'); assert.equal(after.state.owner, 'human');
      assert.deepEqual(after.state.handoff, handoff);
      await resetSimConversation(db, blobStore, handed.convId);
    }

    // F4: committing erasure alone immediately denies old-subject reads, before bulk revocation.
    {
      const barrierId = conversationIdFor('sim', 'atomic-erasure', env);
      const doc = await ensureConversation(db, { convId: barrierId, transport: 'sim', numberHash: 'barrier-hash', nowMs: clock });
      const upload = await storeInboundFile(deps, { convId: barrierId, subjectId: doc.subjectId, bytes: tinyPdf(), mimeType: 'application/pdf' });
      assert.ok(await readFileForSubject({ db, store: blobStore }, upload.file!.fileId, doc.subjectId));
      assert.equal((await acquireLease(db, barrierId, 'erase-owner', clock)).ok, true);
      const erasedState = initialFunnelState({ nowMs: clock }); erasedState.stage = 'erased'; erasedState.erasureRequestedAtMs = clock;
      await commitTurn(db, { convId: barrierId, owner: 'erase-owner', nowMs: clock, state: erasedState,
        transcript: [], inboundId: 'erase-atomic', consents: [], handoff: null, events: [], rotateSubject: true });
      assert.equal((await db.doc(`sanad_files/${upload.file!.fileId}`).get()).data()?.status, 'active', 'bulk revocation never ran');
      assert.equal(await readFileForSubject({ db, store: blobStore }, upload.file!.fileId, doc.subjectId), null);
      const barrier = (await db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(doc.subjectId).get()).data()!;
      assert.equal(barrier.revoked, true); assert.equal(barrier.reason, 'erasure'); assert.equal(barrier.revokedAt.toMillis(), clock);
      await resetSimConversation(db, blobStore, barrierId);
    }
    // «بقرا رسايلك» arrives while the next turn is being worked out: that turn's older copy of the state never says it did not. After an erasure it is another person.
    for (const erased of [false, true]) {
      const lineId = conversationIdFor('sim', `told-${erased}`, env); await ensureConversation(db, { convId: lineId, transport: 'sim', numberHash: `told-${erased}`, nowMs: clock, reads: true });
      const ref = conversationRef(db, lineId), older = (await ref.get()).data()!.state; assert.equal(older.readsToldAtMs, undefined);
      assert.equal((await acquireLease(db, lineId, 'line-owner', clock)).ok, true); await ref.update({ 'state.readsToldAtMs': clock - 5, 'state.hears': true });
      const turn = { convId: lineId, owner: 'line-owner', nowMs: clock, state: erased ? { ...older, stage: 'erased' as const, erasureRequestedAtMs: clock } : older, transcript: [], inboundId: 'line-1', consents: [], handoff: null, events: [], rotateSubject: erased };
      await commitTurn(db, turn); const state = (await ref.get()).data()!.state; assert.deepEqual([state.readsToldAtMs, state.hears], erased ? [undefined, undefined] : [clock - 5, true]);
      // The simulator shows every reply at once, so it has told them.
      assert.equal((await acquireLease(db, lineId, 'line-owner', clock)).ok, true); const { readsToldAtMs: _told, ...untold } = state; await ref.update({ state: untold });
      await commitTurn(db, { ...turn, state: untold as typeof older, inboundId: 'line-2', rotateSubject: false, replies: [{ kind: 'text', text: `${copy.HELLO}\n${copy.AI_NOTICE}\n\n${copy.ROUTING_ASK}` }] }); assert.equal((await ref.get()).data()!.state.readsToldAtMs, clock);
      await resetSimConversation(db, blobStore, lineId);
    }
    // F5: simulate a crash after marking consumption but before committing the confirmation turn.
    for (const status of ['shown', 'none'] as const) {
      const label = `preview-retry-${status}`;
      await send(label, 'بدور على شغل', {}, true); await send(label, 'كمل'); await send(label, 'موافق');
      const card = await send(label, SYNTHETIC_CVS[0].text);
      assert.equal(card.state.stage, 'card');
      const identity = { convId: card.convId, numberHash: numberHashFor(simNumberKey(staffUid, label), env), nowMs: clock };
      assert.equal(await markPreviewUsed(db, { ...identity, status, vacancyIds: ['before-crash'] }), true);
      const claimBeforeRetry = (await db.doc(`sanad_previews/${identity.numberHash}`).get()).data();
      if (status === 'none') {
        // B3 (rule change, pending owner ratification — audit report decision 3): a 'none' marking
        // must NOT consume the number's one free preview. The claim stays open ('claimed'); only
        // the empty result is recorded. If the owner rejects B3, this test is reverted with the code.
        assert.equal(claimBeforeRetry!.status, 'claimed', "B3: a 'none' result leaves the claim open");
        assert.equal(claimBeforeRetry!.noneCount, 1);
        assert.deepEqual(claimBeforeRetry!.vacancyIds, []);
      }
      // This is the uncommitted inbound retried after a restart.
      const confirmation = request(label, inbound('1'));
      const retry = await runFunnelTurn({ ...deps, nowMs: clock }, confirmation);
      assert.equal(retry.status, 'ok'); if (retry.status !== 'ok') throw new Error();
      assert.equal(retry.state.stage, 'paywall'); assert.equal(retry.handoff, null);
      assert.ok((retry.replies[0].kind === 'text' ? retry.replies[0].text : retry.replies[0].caption).includes('لقيتلك'));
      {
        // Legacy pre-commit shown claims with a still-uncommitted card recover lazily too.
        // B3: the retry found real jobs, so the still-open claim is consumed by an actual show —
        // exactly once (the pre-crash 'none' showed the customer nothing, so this retry is the
        // first and only preview display; the duplicate-inbound assertion below proves no re-show).
        const claimAfterRetry = (await db.doc(`sanad_previews/${identity.numberHash}`).get()).data();
        assert.equal(claimAfterRetry!.status, 'shown');
        assert.equal(claimAfterRetry!.attempts, 1);
        if (status === 'none') assert.equal(claimAfterRetry!.noneCount, 1, 'the earlier none stays recorded');
        assert.equal(claimAfterRetry!.vacancyIds.length, 3);
        assert.ok(claimAfterRetry!.vacancyIds.every((id: string) => id.startsWith('vacancy_')));
        // Idempotent on the new state too: re-marking 'shown' must not overwrite the real show.
        assert.equal(await markPreviewUsed(db, { ...identity, status: 'shown', vacancyIds: ['must-not-overwrite'] }), true);
        assert.deepEqual((await db.doc(`sanad_previews/${identity.numberHash}`).get()).data(), claimAfterRetry, "re-marking a 'shown' claim is a no-op");
      }
      assert.equal(await markPreviewUsed(db, { ...identity, convId: 'different_conversation_123', status, vacancyIds: [] }), false);
      assert.deepEqual(await claimExtractionAttempt(db, { ...identity, replacement: false }), { ok: false, reason: 'used' });
      assert.equal((await runFunnelTurn({ ...deps, nowMs: clock }, confirmation)).status, 'duplicate');
      await resetSimConversation(db, blobStore, card.convId);
    }

    // F14: two PDFs before consent extract only the second and physically purge the replaced file.
    {
      const label = 'conflicting-pdfs'; const first = await send(label, 'بدور على شغل');
      const subjectId = (await conversationRef(db, first.convId).get()).data()!.subjectId;
      const one = await storeInboundFile(deps, { convId: first.convId, subjectId, bytes: tinyPdf(), mimeType: 'application/pdf' });
      const two = await storeInboundFile(deps, { convId: first.convId, subjectId, bytes: tinyPdf(2), mimeType: 'application/pdf' });
      const callsBefore = provider.calls.length;
      await send(label, '', one); await send(label, '', two);
      assert.equal(provider.calls.length, callsBefore);
      const replaced = (await db.doc(`sanad_files/${one.file!.fileId}`).get()).data()!;
      assert.equal(replaced.status, 'purged'); assert.equal(blobStore.contents.has(replaced.objectKey), false);
      const card = await send(label, 'موافق'); assert.equal(card.state.stage, 'card');
      assert.equal(provider.calls.length, callsBefore + 1);
      assert.equal(provider.calls.at(-1)?.documents?.length, 1); assert.equal(provider.calls.at(-1)?.documents?.[0].pages, 2);
      await resetSimConversation(db, blobStore, first.convId);
    }

    // Campaign 2026-12-23: a Word CV waits for the consent like a PDF, is read as text after it, and is never a transfer receipt.
    {
      const label = 'word-cv'; const first = await send(label, 'بدور على شغل');
      const subjectId = (await conversationRef(db, first.convId).get()).data()!.subjectId, callsBefore = provider.calls.length;
      const word = (bytes = tinyDocx()) => storeInboundFile(deps, { convId: first.convId, subjectId, bytes, mimeType: DOCX_MIME });
      const damaged = await send(label, 'cv.docx', await word(new Uint8Array([1, 2, 3])));
      assert.deepEqual([damaged.replies.map(r => r.kind === 'text' && r.text), damaged.state.cvParts.length], [[copy.FILE_UNREADABLE], 0]);
      const cv = await word(); assert.equal(cv.kind, 'pdf'); assert.equal(cv.file?.pages, 1);
      const waiting = await send(label, 'cv.docx', cv);
      assert.deepEqual([waiting.state.stage, waiting.state.consent, waiting.state.cvParts.length], ['consent', null, 1]);
      assert.equal(provider.calls.length, callsBefore, 'no analysis before the consent');
      const card = await send(label, 'موافق'); assert.equal(card.state.stage, 'card');
      assert.equal(provider.calls.length, callsBefore + 1);
      assert.equal(provider.calls.at(-1)?.documents?.length, 0); assert.ok(provider.calls.at(-1)?.user.includes('Accountant with five years of experience'));
      assert.equal((await send(label, '1')).state.stage, 'paywall');
      const atOffer = await send(label, 'cv.docx', await word());
      assert.equal(atOffer.handoff?.reason, 'paywall_media');
      assert.ok(!atOffer.replies.some(r => r.kind === 'text' && r.text === copy.PAYMENT_RECEIVED));
      await resetSimConversation(db, blobStore, first.convId);
    }

    result = await send('main', 'امسح بياناتي'); assert.equal(result.state.stage, 'erased');
    const erased = (await conversationRef(db, convId).get()).data()!;
    assert.notEqual(erased.subjectId, before.subjectId); assert.ok(erased.revokedSubjects.includes(before.subjectId));
    assert.equal(erased.purge.dueAtMs, clock);
    assert.equal((await db.doc(`sanad_files/${stored.file!.fileId}`).get()).data()?.status, 'revoked');
    assert.equal(await readFileForSubject({ db, store: blobStore }, stored.file!.fileId, before.subjectId), null);
    await assert.rejects(storeInboundFile(deps, { convId, subjectId: before.subjectId, bytes: tinyPdf(), mimeType: 'application/pdf' }), /subject_revoked/);
    // Exercise reset's batch boundaries and every owned collection.
    for (let offset = 0; offset < 405; offset += 400) {
      const b = db.batch();
      for (let i = offset; i < Math.min(405, offset + 400); i++) b.set(conversationRef(db, convId).collection('inbound').doc(`extra-${i}`), { atMs: clock });
      await b.commit();
    }
    await resetSimConversation(db, blobStore, convId);
    assert.equal((await conversationRef(db, convId).get()).exists, false);
    assert.equal((await conversationRef(db, convId).collection('inbound').get()).size, 0);
    assert.equal((await conversationRef(db, convId).collection('messages').get()).size, 0);
    for (const col of ['sanad_handoffs', 'sanad_consents', 'sanad_funnel_events']) assert.equal((await db.collection(col).where('convId', '==', convId).get()).size, 0);
    assert.equal((await db.doc(`sanad_previews/${numberHash}`).get()).exists, false);
    assert.equal((await db.doc(`sanad_files/${stored.file!.fileId}`).get()).data()?.status, 'purged');
    assert.equal(blobStore.contents.size, 0);
    await send('main', 'بدور على شغل', {}, true); await send('main', 'كمل'); await send('main', 'موافق');
    await send('main', SYNTHETIC_CVS[0].text); result = await send('main', '1');
    assert.equal(result.state.preview?.status, 'shown', 'reset restores the same label preview');

    // Gateway has the same engine and dedup, but never gets a simulator transcript.
    const gateway = await runFunnelTurn({ ...deps, nowMs: ++clock }, { transport: 'gateway', chatKey: 'fake-gateway', numberKey: '01000000000', input: inbound('السلام عليكم') });
    assert.equal(gateway.status, 'ok'); if (gateway.status !== 'ok') throw new Error();
    assert.equal(await ownSimConversation(db, gateway.convId, staffUid), null);
    transcript = await readTranscript(db, gateway.convId); assert.equal(transcript.length, 0);
    await assert.rejects(resetSimConversation(db, blobStore, gateway.convId), /Not a simulator/);
    // The fenced worker/runner commit writes document and question as ordered, separate outbox replies.
    const gatewayId = 'gateway-document-test', gatewayState = initialFunnelState({ nowMs: clock, synthetic: true });
    Object.assign(gatewayState, { stage: 'card', profile: state.profile, profileConfirmedAtMs: null, profileDemographics: state.profileDemographics,
      paid: state.paid, consent: state.consent, applyConsent: state.applyConsent,
      cvSource: [{ kind: 'text', text: MASTER_CV_FIXTURES[0].text, fileId: null, mimeType: null, bytes: 0, pages: null, inboundId: 'source', atMs: clock }],
      // interviewDone: this case covers outbox ordering of document + question, not the Phase M interview.
      master: { status: 'building', hash: null, version: null, editRounds: 0, failures: 0, interviewDone: true } });
    await conversationRef(db, gateway.convId).update({ state: gatewayState });
    await db.doc(`gateway_conversations/${gatewayId}`).set({ sanad: { owner: 'sanad', seq: 1, protected: true } });
    // The seeded card has no dispatch proof. An early confirmation must re-show it, not build a master.
    const earlyCard = await runFunnelTurn({ ...deps, nowMs: clock }, { transport: 'gateway', chatKey: 'fake-gateway',
      numberKey: '01000000000', input: inbound('1'),
      gateway: { gatewayConversationId: gatewayId, session: 'test-99', workId: null, messageDocId: null, storedFileId: null } });
    assert.equal(earlyCard.status, 'ok'); if (earlyCard.status !== 'ok') throw new Error('Card turn failed');
    assert.equal(earlyCard.state.stage, 'card'); assert.equal(earlyCard.state.master?.status, 'building');
    assert.equal(earlyCard.state.profileConfirmedAtMs, null);
    assert(earlyCard.replies.every(reply => reply.kind === 'text'));
    await db.doc('gateway_sessions/test-99').set({ status: 'WORKING' });
    await db.doc('sanad_gateway_sessions/test-99').set({ mode: 'transfer_only' });
    const dispatchedAt = ++clock;
    const dispatched = await dispatchSanadOutbox({ db, env: { ...env, SANAD_GATEWAY_SESSIONS: 'test-99' },
      now: () => dispatchedAt, sleep: async () => {}, runtimeFresh: async () => runtime,
      claimSlot: async () => { throw new Error('dry dispatch must not claim'); },
      recordSuccess: async () => {}, recordFailure: async () => {}, mirror: async () => {},
      send: async () => { throw new Error('dry dispatch must not send'); } }, { gatewayConversationId: gatewayId });
    assert.equal(dispatched.dryRun, 1);
    assert.equal((await conversationRef(db, gateway.convId).get()).data()!.state.cardQuestion.sentAtMs, dispatchedAt);
    const gatewayInput = inbound('1');
    const gatewayMaster = await runFunnelTurn({ ...deps, nowMs: clock }, { transport: 'gateway', chatKey: 'fake-gateway',
      numberKey: '01000000000', input: gatewayInput,
      gateway: { gatewayConversationId: gatewayId, session: 'test-99', workId: null, messageDocId: null, storedFileId: null } });
    assert.equal(gatewayMaster.status, 'ok');
    if (gatewayMaster.status !== 'ok') throw new Error('Master turn failed');
    assert.equal(gatewayMaster.state.stage, 'cv_review', 'a delivered card advances on the next customer answer');
    const queued = (await db.collection('sanad_outbox').where('convId', '==', gateway.convId).get()).docs.map(d => d.data())
      .filter(entry => gatewayInput.kind === 'inbound' && entry.turnKey === gatewayInput.message.id).sort((a, b) => a.index - b.index);
    assert.deepEqual(queued.map(entry => entry.index), [0, 1]); assert.equal(queued[0].document.mimeType, 'application/pdf');
    assert.equal(queued[0].document.caption, copy.MASTER_CAPTION); assert.equal(queued[1].text, copy.MASTER_REVIEW);
    assert.equal(queued[1].document, undefined); assert(queued.every(entry => entry.status === 'queued'));
    assert.equal((await readTranscript(db, gateway.convId)).length, 0);
    sanadLog.info('test', 'Passed emulator funnel flow, dedup, leases, erasure, reset and transport isolation');
  } finally {
    for (const collection of await db.listCollections()) await db.recursiveDelete(collection);
    await deleteApp(app);
  }
}
main().catch(error => { sanadLog.error('test', 'Funnel emulator suite failed', error); process.exitCode = 1; });
