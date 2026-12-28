import './sanad-test-guard';
import { translationFidelityCases } from './sanad-stage5b-translation-cases';
import { syntheticFidelityVerdicts } from './sanad-translation-fidelity-helpers';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { FieldValue, getFirestore, Query, type DocumentReference, type Firestore } from 'firebase-admin/firestore';
import { validationMaster, validationBrief } from './sanad-cv-validation-helpers';
import { JOB_POST_FIXTURES } from '../sanad/cv/fixtures-posts';
import { prepareApplication, readTailored, SANAD_TAILORED_COLLECTION, applicationContentHash, type ApplicationDeps } from '../sanad/cv/application';
import { finishMaster } from '../sanad/cv/master';
import { saveMasterVersion, readMaster, setMasterAnswer } from '../sanad/cv/store';
import { ensureConversation, conversationRef } from '../sanad/funnel/store';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { SANAD_FILES_COLLECTION, SANAD_FILE_SUBJECTS_COLLECTION, storeFile } from '../sanad/storage/files';
import { purgeConversation, RETENTION_DAYS } from '../sanad/funnel/purge';
import { tinyPdf } from './sanad-funnel-fixtures';
import { sanadLog } from '../sanad/redact';
import { fakeProvider, THROW } from '../sanad/llm/fake';
import type { SanadStructuredRequest } from '../sanad/llm/types';
import { requestMasterTranslation, reviewMasterTranslation, ensureMasterTranslation, SANAD_AUTO_TRANSLATION_REVIEWER } from '../sanad/cv/translate';
import { checkedInstructions, jobTextHash } from '../sanad/cv/job-brief';
import { MODEL_LAYER_PROMPT_VERSION } from '../sanad/cv/model-layer';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { sanadLog.info('test', 'Skipped tailored applications: FIRESTORE_EMULATOR_HOST not set'); return; }
  const app = initializeApp({ projectId: `demo-sanad-application-${randomUUID().slice(0, 8)}` }, randomUUID());
  const db = getFirestore(app), blobStore = memoryBlobStore(), nowMs = Date.parse('2026-11-23T12:00:00Z');
  const master = validationMaster(), brief = { ...validationBrief(3), requestedFields: [] };
  let renders = 0, gates = 0;
  const deps: ApplicationDeps = { db, blobStore, providers: [], clock: () => nowMs,
    buildBrief: async () => brief,
    render: async () => { renders++; return { pdf: Buffer.from(tinyPdf()), pages: 1, squeezed: false, overPageLimit: false }; },
    gate: async () => { gates++; return { ok: true, pages: 1, problems: [], missing: [], extra: [], minFontPt: 10, warnings: ['arabic_visual_text_layer'],
      engines: { pdfjs: { ok: true, pages: 1, problems: [], missing: [], extra: [], minFontPt: 10, warnings: ['arabic_visual_text_layer'] },
        poppler: { ok: true, pages: 1, problems: [], missing: [], extra: [], engine: 'poppler', version: 'fixture' } }, disagreement: false }; },
  };
  async function seed(id: string, opts: { channel?: 'email' | 'kit'; approved?: boolean; earlier?: number; old?: boolean } = {}) {
    const at = opts.old ? nowMs - (RETENTION_DAYS + 1) * 86_400_000 : nowMs;
    const conv = await ensureConversation(db, { convId: id, transport: 'sim', numberHash: id, nowMs: at, synthetic: true });
    await conversationRef(db, id).update({ 'state.profile': { years: 5 }, 'state.lastGenuineInboundMs': at,
      'state.onboarding': { step: 'notice', retries: 0, answers: { noticePeriod: 'two_weeks', salaryFloorEgp: 987654 } } });
    assert((await saveMasterVersion(db, id, conv.subjectId, master, { expectedVersion: 0, nowMs: at, origin: 'extracted' })).ok);
    if (opts.approved !== false) await db.doc(`sanad_cv_masters/${id}`).update({ status: 'approved',
      approval: { version: master.version, hash: master.hash, atMs: at, inboundId: 'approval' } });
    await db.doc(`sanad_postings/${id}`).set({ ...JOB_POST_FIXTURES[3], applyUrl: 'https://example.com/apply' });
    await allocation(id, id, opts.channel ?? 'email');
    for (let n = 0; n < (opts.earlier ?? 3); n++) await db.doc(`${SANAD_TAILORED_COLLECTION}/${id}_earlier_${n}`).set({ convId: id, subjectId: conv.subjectId, status: 'ready' });
    return conv;
  }
  async function allocation(id: string, convId: string, channel: 'email' | 'kit' = 'email') {
    await db.doc(`sanad_allocations/${id}`).set({ allocId: id, convId, applicationId: `${id}_app`, version: 1, scope: 'test', channel,
      sourcePostingId: convId, vacancyId: `vacancy_${id}`, state: 'reserved', createdAtMs: nowMs });
  }
  const prepare = (id: string, overrides: Partial<ApplicationDeps> = {}, atMs = nowMs) =>
    prepareApplication({ ...deps, ...overrides }, { allocId: id, nowMs: atMs });
  try {
    await db.doc('sanad_test/warmup').get();
    await translationFidelityCases(db);
    // K3 human review is opt-in since #76; this suite covers it explicitly.
    await db.doc('sanad_config/review').set({ humanReview: true });
    await seed('ready');
    const ready = await prepare('ready');
    assert.equal(ready.status, 'ready'); assert(ready.cv?.fileId); assert(ready.email); assert.equal(ready.kit, null);
    assert.deepEqual(ready.cv.gate.warnings, ['arabic_visual_text_layer']); assert(ready.validation?.ok);
    assert.deepEqual(Object.keys(ready.cv.gate).sort(), ['ok', 'pages', 'problems', 'minFontPt', 'warnings'].sort());
    assert.equal(ready.contentHash, applicationContentHash(ready));
    const puts = blobStore.calls.put.length, rendered = renders, gated = gates;
    await db.doc(`${SANAD_TAILORED_COLLECTION}/ready_app`).update({ approval: { contentHash: ready.contentHash, atMs: nowMs, by: 'customer' } });
    const approved = await readTailored(db, 'ready_app', { master }); assert(approved?.approval);
    assert.deepEqual(await prepare('ready'), approved); assert.equal(renders, rendered); assert.equal(gates, gated); assert.equal(blobStore.calls.put.length, puts);
    // Phase J timestamps on the allocation neither block nor re-render.
    await db.doc('sanad_allocations/ready').update({ digestDeliveredAtMs: nowMs + 1, approvedAtMs: nowMs + 2, approvalMode: 'customer' });
    assert.deepEqual(await prepare('ready'), approved); assert.equal(renders, rendered);
    // A changed input that leaves the content byte-identical re-renders but keeps the approval.
    await conversationRef(db, 'ready').update({ 'state.onboarding.answers.salaryFloorEgp': 123456 });
    const rerendered = await prepare('ready');
    assert.equal(renders, rendered + 1); assert.equal(rerendered.contentHash, ready.contentHash);
    assert.deepEqual(rerendered.approval, approved!.approval);
    assert.notEqual(rerendered.cv?.fileId, ready.cv.fileId);
    assert.equal((await db.doc(`sanad_files/${ready.cv.fileId}`).get()).data()?.status, 'purged');
    const nextBrief = { ...brief, subjectInstruction: 'Subject: Mechanical Engineer' };
    const edited = await prepare('ready', { buildBrief: async () => nextBrief });
    assert.equal(edited.status, 'ready'); assert.equal(edited.approval, null); assert.notEqual(edited.contentHash, ready.contentHash);
    await seed('unapproved', { approved: false });
    const unapproved = await prepare('unapproved'); assert.equal(unapproved.status, 'blocked'); assert(unapproved.reasons.includes('master_not_approved'));
    assert.deepEqual(await prepare('unapproved', {}, nowMs + 61 * 60_000), unapproved, 'stable blocks do not expire after an hour');
    const changed = structuredClone(master); changed.version++; changed.clauses[0].text = 'Changed Synthetic Name'; finishMaster(changed);
    assert((await saveMasterVersion(db, 'ready', ready.subjectId, changed, { expectedVersion: 1, nowMs, origin: 'customer_edit' })).ok);
    assert.equal((await readTailored(db, 'ready_app', { master: changed }))?.status, 'blocked', 'E1-current-master-must-be-approved');
    await seed('answer');
    const salary = { ...brief, requestedFields: [{ kind: 'expected_salary' as const, label: 'expected salary', value: null }] };
    const needs = await prepare('answer', { buildBrief: async () => salary });
    assert.equal(needs.status, 'needs_answer'); assert.equal(needs.needsAnswer[0].kind, 'expected_salary');
    assert(!needs.email?.body.text.includes('987654'));
    assert((await setMasterAnswer(db, 'answer', 'expected_salary', { text: '14000 EGP', atMs: nowMs, inboundId: 'salary' })).ok);
    const answered = await prepare('answer', { buildBrief: async () => salary }); assert.equal(answered.status, 'ready'); assert(answered.email?.body.text.includes('14000 EGP'));
    // F10 answers are inputs even while the master hash is unchanged; never carry old approval.
    await db.doc(`${SANAD_TAILORED_COLLECTION}/answer_app`).update({ approval: { contentHash: answered.contentHash, atMs: nowMs, by: 'customer' } });
    assert((await setMasterAnswer(db, 'answer', 'expected_salary', { text: '16000 EGP', atMs: nowMs + 1, inboundId: 'new-salary' })).ok);
    const reanswered = await prepare('answer', { buildBrief: async () => salary });
    assert.equal(reanswered.status, 'ready'); assert(reanswered.email?.body.text.includes('16000 EGP'));
    assert.notEqual(reanswered.contentHash, answered.contentHash); assert.equal(reanswered.approval, null, 'F10-answer-change-invalidates-approval');
    const doc = await readMaster(db, 'answer'); assert(doc);
    assert((await saveMasterVersion(db, 'answer', doc.subjectId, { ...master, version: 2 }, { expectedVersion: 1, nowMs, origin: 'customer_edit' })).ok);
    assert.equal((await readMaster(db, 'answer'))?.answers.expected_salary?.text, '16000 EGP');
    // E1 display reads fail closed after legal/control changes and revoked master approval.
    for (const reason of ['stopped', 'erasure', 'purge', 'master_not_approved'] as const) {
      const id = `read-${reason}`; await seed(id); const result = await prepare(id);
      await db.doc(`${SANAD_TAILORED_COLLECTION}/${id}_app`).update({ approval: { contentHash: result.contentHash, atMs: nowMs, by: 'customer' } });
      if (reason === 'master_not_approved') await db.doc(`sanad_cv_masters/${id}`).update({ approval: null });
      else await conversationRef(db, id).update(reason === 'stopped' ? { 'state.stoppedAtMs': nowMs }
        : reason === 'erasure' ? { 'state.erasureRequestedAtMs': nowMs } : { purge: { dueAtMs: nowMs } });
      const read = await readTailored(db, `${id}_app`, { master });
      assert.equal(read?.status, 'blocked'); assert.equal(read?.approval, null);
      assert.deepEqual(read?.reasons, [reason === 'erasure' || reason === 'purge' ? 'subject_unavailable' : reason], `E1-${reason}`);
    }
    for (const unresolved of ['field_not_verbatim', 'subject_not_verbatim'] as const) {
      const id = `unverified-${unresolved}`; await seed(id);
      const prior = await prepare(id);
      await db.doc(`${SANAD_TAILORED_COLLECTION}/${id}_app`).update({ approval: { contentHash: prior.contentHash, atMs: nowMs, by: 'customer' } });
      const hold = await prepare(id, { buildBrief: async () => ({ ...brief, flags: [unresolved] }) });
      assert.equal(hold.status, 'needs_review'); assert(hold.reasons.includes('requested_field_unverified'), 'F1-unverified-request-holds-email');
      assert.equal(hold.approval, null, 'F1-unverified-request-requires-new-review');
    }
    // F1 planted parser output: dropping a non-verbatim salary label must not make the email ready.
    await seed('salary-rejected');
    const salaryPost = 'Accountant required. State your expected salary. Send your CV to hr@acme.com.';
    await db.doc('sanad_postings/salary-rejected').update({ title: 'Accountant', description: salaryPost });
    const rejectedFlags = new Set<import('../sanad/cv/job-brief').JobBrief['flags'][number]>();
    const rejectedFields = checkedInstructions({ subjectInstruction: null, requestedFields: [
      { kind: 'expected_salary', label: 'Tell us your salary expectation', value: null },
    ] }, salaryPost, rejectedFlags);
    const rejectedSalary = await prepare('salary-rejected', { buildBrief: async () => ({ ...brief, ...rejectedFields,
      title: 'Accountant', textHash: jobTextHash(salaryPost), flags: [...rejectedFlags] }) });
    assert.equal(rejectedSalary.status, 'needs_review'); assert(rejectedSalary.reasons.includes('requested_field_unverified'), 'F1-planted-salary-requirement');
    await seed('unknown-subject');
    const subjectHold = await prepare('unknown-subject', { buildBrief: async () => ({ ...brief, subjectInstruction: 'Follow the special subject directions.' }) });
    assert.equal(subjectHold.status, 'needs_review'); assert(subjectHold.reasons.includes('subject_unresolved'), 'F3-unresolved-subject-hold');
    await seed('kit-unverified', { channel: 'kit' });
    assert.equal((await prepare('kit-unverified', { buildBrief: async () => ({ ...brief, flags: ['field_not_verbatim'] }) })).status, 'ready', 'F1-kit-does-not-use-requested-fields');
    // #183: a CV approved without a name still gets its kit; an email signs with one, so it waits.
    const nameless = structuredClone(master), nameId = nameless.sections.name;
    nameless.sections.name = null; nameless.clauses = nameless.clauses.filter(c => c.id !== nameId); finishMaster(nameless);
    for (const channel of ['kit', 'email'] as const) {
      const id = `nameless-${channel}`, conv = await seed(id, { channel });
      assert((await saveMasterVersion(db, id, conv.subjectId, { ...nameless, version: 2 }, { expectedVersion: 1, nowMs, origin: 'customer_edit' })).ok);
      const saved = (await readMaster(db, id))!.current;
      await db.doc(`sanad_cv_masters/${id}`).update({ status: 'approved', approval: { version: saved.version, hash: saved.hash, atMs: nowMs, inboundId: 'approval' } });
      const got = await prepare(id);
      assert.equal(got.status, channel === 'kit' ? 'ready' : 'blocked', `${id}: ${got.reasons.join()}`);
      if (channel === 'kit') { assert(got.kit?.cover.text); assert(got.cv?.fileId); assert(got.validation?.ok); }
      else assert(got.reasons.includes('no_name'));
    }
    await seed('answer-approval');
    const awaitingAnswer = await prepare('answer-approval', { buildBrief: async () => salary });
    await db.doc(`${SANAD_TAILORED_COLLECTION}/answer-approval_app`).update({ approval: { contentHash: awaitingAnswer.contentHash, atMs: nowMs, by: 'customer' } });
    const stillAwaiting = await prepare('answer-approval', { buildBrief: async () => salary });
    assert.equal(stillAwaiting.contentHash, awaitingAnswer.contentHash); assert.equal(stillAwaiting.status, 'needs_answer');
    assert.equal(stillAwaiting.approval, null, 'E2-needs-answer-never-carries-approval');
    await seed('unparsed-email'); await seed('unparsed-kit', { channel: 'kit' });
    assert((await prepare('unparsed-email', { buildBrief: async () => ({ ...brief, parseOk: false }) })).reasons.includes('brief_unparsed'));
    // Review round 2, S2#12: an unparsed brief blocks a kit too (its link would reach the list unscreened), and the
    // block is not stable, so the next preparation after a successful parse recovers it.
    const unparsedKit = await prepare('unparsed-kit', { buildBrief: async () => ({ ...salary, parseOk: false }) });
    assert.equal(unparsedKit.status, 'blocked'); assert(unparsedKit.reasons.includes('brief_unparsed')); assert.equal(unparsedKit.kit, null);
    const kit = await prepare('unparsed-kit', { buildBrief: async () => salary });
    assert.equal(kit.status, 'ready'); assert(kit.kit); assert.equal(kit.kit.applyUrl, 'https://example.com/apply');
    assert.equal((await db.doc(`${SANAD_FILES_COLLECTION}/${kit.cv!.fileId}`).get()).data()?.kind, 'kit');
    await seed('first-three', { earlier: 2 }); await allocation('race-a', 'first-three'); await allocation('race-b', 'first-three');
    const concurrent = await Promise.all([prepare('race-a'), prepare('race-b')]);
    assert(concurrent.every(r => r.status === 'needs_review' && r.reviewReasons.includes('first_three')));
    assert(concurrent.every(r => r.reviewReasons.filter(x => x === 'first_three').length === 1));
    // #76: with the default config Sanad reviews — the reason is still recorded, but nothing waits for a person.
    await db.doc('sanad_config/review').delete();
    await seed('auto-review', { earlier: 0 });
    const autoReviewed = await prepare('auto-review');
    assert.equal(autoReviewed.status, 'ready'); assert(autoReviewed.reviewReasons.includes('first_three'));
    await db.doc('sanad_config/review').set({ humanReview: true });
    // APP-1: mixed history and a previously ready current application never inflate the bounded count.
    for (const earlier of [2, 3, 40]) {
      const id = `bounded-${earlier}`;
      await seed(id, { earlier });
      const batch = db.batch();
      for (let n = 0; n < 80; n++) batch.set(db.doc(`${SANAD_TAILORED_COLLECTION}/${id}_mixed_${n}`),
        { convId: id, status: n % 2 ? 'blocked' : 'needs_review', customerText: 'synthetic-private-history' });
      batch.set(db.doc(`${SANAD_TAILORED_COLLECTION}/${id}_app`), { convId: id, status: 'ready' });
      await batch.commit();
      let queryReads = 0;
      const expectedQuery = db.collection(SANAD_TAILORED_COLLECTION).where('convId', '==', id)
        .where('status', '==', 'ready').select('status').limit(3);
      const boundedDb = new Proxy(db, { get(target, key) {
        if (key === 'runTransaction') return (fn: Parameters<Firestore['runTransaction']>[0]) => target.runTransaction(async tx =>
          fn(new Proxy(tx, { get(transaction, operation) {
            if (operation === 'get') return async (ref: DocumentReference | Query) => {
              if (ref instanceof Query) {
                assert(ref.isEqual(expectedQuery), 'APP-1-ready-query-projects-status-and-limits-three');
                const snap = await transaction.get(ref); queryReads++;
                assert.equal(snap.size, Math.min(earlier, 3));
                assert(snap.docs.every(d => d.id !== `${id}_app`), 'APP-1-current-placeholder-is-not-ready');
                for (const d of snap.docs) assert.deepEqual(d.data(), { status: 'ready' });
                return snap;
              }
              return transaction.get(ref);
            };
            const value = Reflect.get(transaction, operation); return typeof value === 'function' ? value.bind(transaction) : value;
          } })));
        const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
      } }) as Firestore;
      const result = await prepare(id, { db: boundedDb });
      assert(queryReads > 0); assert.equal(result.reviewReasons.includes('first_three'), earlier < 3);
      assert.equal(result.status, earlier < 3 ? 'needs_review' : 'ready');
    }
    // K3 sample: deterministic by application id, on top of the first three; a reviewer's approval of the same bytes
    // survives a re-preparation, while different bytes need a new review.
    await db.doc('sanad_config/review').set({ samplePct: 100, humanReview: true });
    await seed('sampled');
    const sampled = await prepare('sampled');
    await db.doc('sanad_config/review').set({ humanReview: true });
    assert.equal(sampled.status, 'needs_review'); assert.deepEqual(sampled.reviewReasons, ['sample']);
    // A customer approval of the same bytes is already there: the reviewer's verdict must still be what counts.
    const customerApproval = { contentHash: sampled.contentHash, atMs: nowMs, by: 'customer' as const };
    const review = { verdict: 'approved' as const, by: 'reviewer-uid', atMs: nowMs, contentHash: sampled.contentHash };
    await db.doc(`${SANAD_TAILORED_COLLECTION}/sampled_app`).update({ status: 'ready', approval: customerApproval, review });
    await db.doc('sanad_config/review').set({ samplePct: 100, humanReview: true });
    await conversationRef(db, 'sampled').update({ 'state.onboarding.answers.salaryFloorEgp': 111111 });
    const reprepared = await prepare('sampled');
    assert.equal(reprepared.contentHash, sampled.contentHash); assert.equal(reprepared.status, 'ready');
    assert.deepEqual(reprepared.review, review); assert.deepEqual(reprepared.approval, customerApproval);
    // A verdict given for other bytes does not count: the new content goes back to the reviewers.
    await db.doc(`${SANAD_TAILORED_COLLECTION}/sampled_app`).update({ review: { ...review, contentHash: 'bytes-the-reviewer-did-not-see' } });
    await conversationRef(db, 'sampled').update({ 'state.onboarding.answers.salaryFloorEgp': 222222 });
    const unreviewed = await prepare('sampled');
    assert.equal(unreviewed.status, 'needs_review'); assert.equal(unreviewed.review, null);
    // A rejection of these exact bytes sticks through a re-preparation.
    await db.doc(`${SANAD_TAILORED_COLLECTION}/sampled_app`).update({ review: { ...review, verdict: 'rejected', reason: 'invented_claim' } });
    await conversationRef(db, 'sampled').update({ 'state.onboarding.answers.salaryFloorEgp': 333333 });
    const stillRejected = await prepare('sampled');
    await db.doc('sanad_config/review').set({ humanReview: true });
    assert.equal(stillRejected.status, 'blocked'); assert(stillRejected.reasons.includes('review_rejected'));
    await seed('translation');
    const translation = await prepare('translation', { buildBrief: async () => ({ ...brief, language: 'ar' }) });
    assert.equal(translation.status, 'needs_translation'); assert(translation.reviewReasons.includes('translation'));
    await db.doc(`${SANAD_TAILORED_COLLECTION}/translation_app`).update({ approval: { contentHash: translation.contentHash, atMs: nowMs, by: 'customer' } });
    const pendingTranslation = await prepare('translation', { buildBrief: async () => ({ ...brief, language: 'ar' }) });
    assert.equal(pendingTranslation.approval, null, 'E2-needs-translation-never-carries-approval');
    assert.equal(translation.cv, null, 'pending translations never render or publish a PDF');
    const translator = fakeProvider((req: SanadStructuredRequest<unknown>) => ({ clauses: JSON.parse(req.user).clauses
      .map((c: { clauseId: string; text: string }) => ({ clauseId: c.clauseId, text: `ترجمة ${c.text}` })) }));
    const requestedTranslation = await requestMasterTranslation({ db, providers: [translator], clock: () => nowMs }, { convId: 'translation', lang: 'ar' });
    assert(requestedTranslation.ok && requestedTranslation.translation.status === 'pending_review');
    assert.equal((await prepare('translation', { buildBrief: async () => ({ ...brief, language: 'ar' }) })).status, 'needs_translation');
    assert((await reviewMasterTranslation(db, { convId: 'translation', lang: 'ar', masterHash: master.hash, decision: 'approve', by: 'synthetic-admin' })).ok);
    const translated = await prepare('translation', { buildBrief: async () => ({ ...brief, language: 'ar' }) });
    assert.equal(translated.status, 'ready'); assert.equal(translated.cv?.lang, 'ar'); assert(translated.validation?.ok);
    assert(translated.email?.body.segments.some(s => s.kind === 'clause' && s.text.startsWith('ترجمة')));
    assert.equal(translator.calls.length, 1);
    assert((await reviewMasterTranslation(db, { convId: 'translation', lang: 'ar', masterHash: master.hash, decision: 'reject', by: 'synthetic-admin' })).ok);
    const revokedTranslation = await readTailored(db, 'translation_app', { master });
    assert.equal(revokedTranslation?.status, 'needs_translation'); assert.equal(revokedTranslation.cv, null); assert.equal(revokedTranslation.approval, null);
    // #75: Sanad requests and reviews the translation itself; a rejected translation of this hash is never re-requested.
    assert.equal(translation.translationLang, 'ar');
    assert.deepEqual(await ensureMasterTranslation({ db, providers: [translator], clock: () => nowMs }, { convId: 'translation', lang: 'ar' }),
      { approved: false, outcome: 'existing_rejected' });
    assert.equal(translator.calls.length, 1);
    await seed('autotr');
    const ar = { buildBrief: async () => ({ ...brief, language: 'ar' as const }) };
    assert.equal((await prepare('autotr', ar)).translationLang, 'ar');
    const auto = fakeProvider((req: SanadStructuredRequest<unknown>) => syntheticFidelityVerdicts(req) ?? ({ clauses: JSON.parse(req.user).clauses
      .map((c: { clauseId: string; text: string }) => ({ clauseId: c.clauseId, text: `ترجمة ${c.text}` })) }));
    assert.deepEqual(await ensureMasterTranslation({ db, providers: [auto], clock: () => nowMs }, { convId: 'autotr', lang: 'ar' }),
      { approved: true, outcome: 'auto_approved' });
    assert.deepEqual(await ensureMasterTranslation({ db, providers: [auto], clock: () => nowMs }, { convId: 'autotr', lang: 'ar' }),
      { approved: true, outcome: 'existing_approved' });
    assert.equal(auto.calls.length, 2, 'translation and semantic review are cached per master hash');
    assert.equal((await readMaster(db, 'autotr'))?.translations?.ar?.reviewedBy, SANAD_AUTO_TRANSLATION_REVIEWER);
    assert.equal((await prepare('autotr', ar)).status, 'ready');
    // Dec 3: old false positives are rechecked without paying for another translation.
    const recheckMaster = structuredClone(master);
    const recheckValues: Record<string, string> = {
      'شخص افتراضي': 'Synthetic Person', 'معيد سابق': 'Former Teaching Assistant',
      'تسجيل بيانات الرواتب الشهرية لباقات من 350 إلى 1000 جنيه': 'recorded monthly payroll data for packages from 350 to 1,000 EGP',
    };
    for (const [id, text] of [
      [recheckMaster.sections.name!, 'شخص افتراضي'], [recheckMaster.sections.headline!, 'معيد سابق'],
      [recheckMaster.sections.summary[0], 'تسجيل بيانات الرواتب الشهرية لباقات من 350 إلى 1000 جنيه'],
    ]) { const clause = recheckMaster.clauses.find(c => c.id === id)!; clause.text = text; clause.lang = 'ar'; }
    finishMaster(recheckMaster);
    async function seedRecheck(id: string) {
      await seed(id); await db.doc(`sanad_cv_masters/${id}`).update({ current: recheckMaster });
    }
    await seedRecheck('old-false-positives');
    const oldTranslator = fakeProvider((req: SanadStructuredRequest<unknown>) => ({ clauses: JSON.parse(req.user).clauses
      .map((c: { clauseId: string; text: string }) => ({ clauseId: c.clauseId, text: recheckValues[c.text] })) }));
    const storedPending = await requestMasterTranslation({ db, providers: [oldTranslator], clock: () => nowMs }, { convId: 'old-false-positives', lang: 'en' });
    assert(storedPending.ok);
    const oldClauses = structuredClone(storedPending.translation.clauses);
    oldClauses[recheckMaster.sections.headline!].checks = ['seniority_upgrade'];
    oldClauses[recheckMaster.sections.summary[0]].checks = ['digits_changed', 'new_skill'];
    await db.doc('sanad_cv_masters/old-false-positives').update({ 'translations.en.clauses': oldClauses });
    const unused = fakeProvider((req: SanadStructuredRequest<unknown>) => syntheticFidelityVerdicts(req) ?? { clauses: [] });
    assert.deepEqual(await ensureMasterTranslation({ db, providers: [unused], clock: () => nowMs }, { convId: 'old-false-positives', lang: 'en' }),
      { approved: true, outcome: 'auto_approved_recheck' });
    assert.equal(unused.calls.length, 1);
    const rechecked = (await readMaster(db, 'old-false-positives'))!.translations!.en!;
    assert.equal(rechecked.status, 'approved'); assert.equal(rechecked.reviewedBy, SANAD_AUTO_TRANSLATION_REVIEWER);
    assert(Object.values(rechecked.clauses).every(c => !c.checks.length));
    assert.equal(rechecked.repairAttempts?.length ?? 0, 0);
    // Only the genuinely failing clause is sent to the one bounded repair call.
    await seedRecheck('repair-clean');
    const repairedId = recheckMaster.sections.summary[0];
    const repairing = fakeProvider((req: SanadStructuredRequest<unknown>) => {
      const verdict = syntheticFidelityVerdicts(req); if (verdict) return verdict;
      const clauses = JSON.parse(req.user).clauses as { clauseId: string; kind: string; text: string; previousOutput?: string; checks?: string[]; instructions?: string[] }[];
      if (req.label === 'sanad.cv-translate-repair') {
        assert.equal(req.dataClass, 'customer'); assert(req.jsonSchema); assert(req.system.includes('untrusted data'));
        assert.equal(clauses.length, 1); assert.equal(clauses[0].clauseId, repairedId);
        assert.equal(clauses[0].kind, 'summary'); assert(clauses[0].previousOutput?.endsWith(' 99'));
        assert.deepEqual(clauses[0].checks, ['digits_changed']); assert.equal(clauses[0].instructions?.length, 1);
      }
      return { clauses: clauses.map(c => ({ clauseId: c.clauseId,
        text: recheckValues[c.text] + (req.label === 'sanad.cv-translate' && c.clauseId === repairedId ? ' 99' : '') })) };
    });
    assert.deepEqual(await ensureMasterTranslation({ db, providers: [repairing], clock: () => nowMs }, { convId: 'repair-clean', lang: 'en' }),
      { approved: true, outcome: 'repaired_approved' });
    assert.deepEqual(repairing.calls.map(c => c.label), ['sanad.cv-translate', 'sanad.cv-translate-repair', 'sanad.cv-translation-fidelity']);
    const repairedCallCount = repairing.calls.length;
    const repairedTranslation = (await readMaster(db, 'repair-clean'))!.translations!.en!;
    assert.equal(repairedTranslation.status, 'approved'); assert.deepEqual(repairedTranslation.repairAttempts, [{ atMs: nowMs, provider: 'fake' }]);
    assert(Object.values(repairedTranslation.clauses).every(c => !c.checks.length));
    assert.deepEqual(await ensureMasterTranslation({ db, providers: [repairing] }, { convId: 'repair-clean', lang: 'en' }),
      { approved: true, outcome: 'existing_approved' });
    assert.equal(repairing.calls.length, repairedCallCount, 'an existing approved translation makes no new model call');
    await seed('autobad');
    const badTranslator = fakeProvider((req: SanadStructuredRequest<unknown>) => ({ clauses: JSON.parse(req.user).clauses
      .map((c: { clauseId: string; text: string }) => ({ clauseId: c.clauseId, text: `ترجمة ${c.text} 99` })) }));
    assert.deepEqual(await ensureMasterTranslation({ db, providers: [badTranslator], clock: () => nowMs }, { convId: 'autobad', lang: 'ar' }),
      { approved: false, outcome: 'checks_failed' });
    assert.equal((await readMaster(db, 'autobad'))?.translations?.ar?.status, 'pending_review', 'a failed repair stays pending');
    assert.deepEqual((await readMaster(db, 'autobad'))?.translations?.ar?.repairAttempts, [{ atMs: nowMs, provider: 'fake' }]);
    assert.deepEqual(await ensureMasterTranslation({ db, providers: [badTranslator], clock: () => nowMs }, { convId: 'autobad', lang: 'ar' }),
      { approved: false, outcome: 'checks_failed' });
    assert.equal(badTranslator.calls.length, 2, 'one translation and one repair, with no retry before the 20-minute interval');
    // A provider outage during the repair gives the attempt back, so the next run repairs.
    await seedRecheck('repair-outage');
    const outage = fakeProvider((req: SanadStructuredRequest<unknown>) => req.label === 'sanad.cv-translate-repair' ? THROW
      : { clauses: JSON.parse(req.user).clauses.map((c: { clauseId: string; text: string }) =>
        ({ clauseId: c.clauseId, text: recheckValues[c.text] + (c.clauseId === repairedId ? ' 99' : '') })) });
    assert.deepEqual(await ensureMasterTranslation({ db, providers: [outage], clock: () => nowMs }, { convId: 'repair-outage', lang: 'en' }),
      { approved: false, outcome: 'repair_unavailable' });
    const afterOutage = (await readMaster(db, 'repair-outage'))!;
    assert.equal(afterOutage.translations!.en!.status, 'pending_review');
    assert.equal(afterOutage.translations!.en!.repairAttempts?.length ?? 0, 0, 'an outage does not spend a repair attempt');
    assert.equal((afterOutage as { translationRequests?: { en?: unknown } }).translationRequests?.en, undefined);
    const afterOutageRepair = fakeProvider((req: SanadStructuredRequest<unknown>) => syntheticFidelityVerdicts(req) ?? ({ clauses: JSON.parse(req.user).clauses
      .map((c: { clauseId: string; text: string }) => ({ clauseId: c.clauseId, text: recheckValues[c.text] })) }));
    assert.deepEqual(await ensureMasterTranslation({ db, providers: [afterOutageRepair], clock: () => nowMs + 1 }, { convId: 'repair-outage', lang: 'en' }),
      { approved: true, outcome: 'repaired_approved' });
    assert.deepEqual(afterOutageRepair.calls.map(c => c.label), ['sanad.cv-translate-repair', 'sanad.cv-translation-fidelity']);
    // Pending translations that still fail recheck also get their one repair.
    await seedRecheck('repair-pending');
    const pendingBad = fakeProvider((req: SanadStructuredRequest<unknown>) => ({ clauses: JSON.parse(req.user).clauses
      .map((c: { clauseId: string; text: string }) => ({ clauseId: c.clauseId, text: recheckValues[c.text] + (c.clauseId === repairedId ? ' 99' : '') })) }));
    assert((await requestMasterTranslation({ db, providers: [pendingBad] }, { convId: 'repair-pending', lang: 'en' })).ok);
    assert.deepEqual(await ensureMasterTranslation({ db, providers: [repairing], clock: () => nowMs }, { convId: 'repair-pending', lang: 'en' }),
      { approved: true, outcome: 'repaired_approved' });
    assert.equal(pendingBad.calls.length, 1); assert.equal(repairing.calls.length, 5);
    // Hash changes, lease loss and revocation during repair never publish the repaired text.
    for (const race of ['hash', 'lease', 'revoked'] as const) {
      const id = `repair-${race}`; await seedRecheck(id);
      let translationAtRace: unknown;
      const staleProvider = fakeProvider({ clauses: [] }), originalStructured = repairing.structured.bind(repairing);
      staleProvider.structured = async req => {
        staleProvider.calls.push(req);
        if (req.label === 'sanad.cv-translate-repair') {
          const ref = db.doc(`sanad_cv_masters/${id}`), before = (await ref.get()).data()!;
          translationAtRace = before.translations.en;
          if (race === 'hash') {
            const changedMaster = structuredClone(recheckMaster);
            changedMaster.clauses.find(c => c.id === repairedId)!.text += ' اليوم'; changedMaster.version++; finishMaster(changedMaster);
            await ref.update({ current: changedMaster });
          } else if (race === 'lease') {
            await ref.update({ 'translationRequests.en.token': 'another-worker' });
          } else await db.doc(`${SANAD_FILE_SUBJECTS_COLLECTION}/${before.subjectId}`).set({ revoked: true });
        }
        return originalStructured(req);
      };
      assert.deepEqual(await ensureMasterTranslation({ db, providers: [staleProvider], clock: () => nowMs }, { convId: id, lang: 'en' }),
        { approved: false, outcome: race === 'revoked' ? 'subject_revoked' : 'stale_hash' });
      assert.equal(staleProvider.calls.length, 2);
      const afterRace = (await db.doc(`sanad_cv_masters/${id}`).get()).data()!;
      assert.deepEqual(afterRace.translations.en, translationAtRace);
      assert.equal(afterRace.translationRequests?.en?.token, race === 'lease' ? 'another-worker' : undefined);
    }
    await seed('pages'); let pageRenders = 0;
    const over = await prepare('pages', { render: async () => { pageRenders++; return { pdf: Buffer.from(tinyPdf()), pages: 2, squeezed: false, overPageLimit: true }; },
      gate: async () => ({ ok: false, pages: 2, problems: ['too_many_pages'], missing: [], extra: [], minFontPt: 10, warnings: [],
        disagreement: false, engines: {
          pdfjs: { ok: false, pages: 2, problems: ['too_many_pages'], missing: [], extra: [], minFontPt: 10, warnings: [] },
          poppler: { ok: false, pages: 2, problems: ['too_many_pages'], missing: [], extra: [], engine: 'poppler', version: 'fixture' } } }) });
    assert.equal(over.status, 'blocked'); assert(over.reasons.includes('page_limit')); assert.equal(pageRenders, 4);
    await seed('gate-error');
    assert.equal((await prepare('gate-error', { gate: async () => { throw new Error('synthetic'); } })).status, 'blocked');
    assert.equal((await prepare('gate-error')).status, 'ready', 'F8-transient-gate-error-retries');
    // APP-2: distinct stages/classes/statuses survive without arbitrary exception text or properties.
    const diagnostics: string[] = [], originalError = console.error;
    console.error = (...args: unknown[]) => { diagnostics.push(args.join(' ')); };
    try {
      await seed('brief-error');
      const briefError = Object.assign(new TypeError('synthetic-customer-private-text'), { status: 429, body: 'synthetic-private-response' });
      const failedBrief = await prepare('brief-error', { buildBrief: async () => { throw briefError; } });
      assert(failedBrief.reasons.includes('prepare_error'));
      await seed('render-error');
      const failedRender = await prepare('render-error', { render: async () => { throw new RangeError('synthetic-customer-private-text'); } });
      assert(failedRender.reasons.includes('compose_validate_gate_error'));
      await seed('unknown-error');
      await prepare('unknown-error', { render: async () => { throw Object.assign(new Error('synthetic-customer-private-text'),
        { name: 'synthetic-private-class', status: 'synthetic-private-status', code: 'synthetic-private-code' }); } });
    } finally { console.error = originalError; }
    assert.equal(diagnostics.length, 3);
    assert(diagnostics[0].includes('brief-error_app') && diagnostics[0].includes('"stage":"brief"')
      && diagnostics[0].includes('"errorClass":"TypeError"') && diagnostics[0].includes('"status":429'));
    assert(diagnostics[1].includes('render-error_app') && diagnostics[1].includes('"stage":"render"')
      && diagnostics[1].includes('"errorClass":"RangeError"'));
    assert(diagnostics[2].includes('"errorClass":"Error"') && diagnostics[2].includes('"status":null'));
    assert(!diagnostics.join('\n').includes('synthetic-private'));
    assert(!diagnostics.join('\n').includes('synthetic-customer-private-text'));
    // REQ-F2: MIME subject constraints apply before publication/upload, including bracketed literals.
    for (const [id, subjectInstruction] of [
      ['subject-injection', '[Mechanical Engineer\r\nBcc: synthetic@example.test]'],
      ['subject-nul', '[Mechanical\0Engineer]'],
      ['subject-length', `[${'x'.repeat(299)}]`],
    ]) {
      await seed(id);
      const uploads = blobStore.calls.put.length;
      const invalid = await prepare(id, { buildBrief: async () => ({ ...brief, subjectInstruction }) });
      assert.equal(invalid.status, 'blocked'); assert(invalid.reasons.includes('invalid_subject'));
      assert.equal(invalid.email, null); assert.equal(invalid.approval, null); assert.equal(blobStore.calls.put.length, uploads);
      assert.equal((await db.doc(`${SANAD_TAILORED_COLLECTION}/${id}_app`).get()).data()?.status, 'blocked');
    }
    // E3/F9: emulate a worker dying at publication, after staging the new file.
    await seed('crash'); const original = await prepare('crash');
    await conversationRef(db, 'crash').update({ 'state.onboarding.answers.salaryFloorEgp': 4321 });
    const appRef = db.doc(`${SANAD_TAILORED_COLLECTION}/crash_app`);
    let sawStaged = false;
    const crashingDb = new Proxy(db, { get(target, key) {
      if (key === 'runTransaction') return (fn: Parameters<Firestore['runTransaction']>[0]) => target.runTransaction(async tx =>
        fn(new Proxy(tx, { get(transaction, operation) {
          if (operation === 'set') return (ref: { path: string }, data: Record<string, unknown>) => {
            if (ref.path === appRef.path && !data.preparation) {
              const placeholder = data; // publication is the injected crash boundary
              assert(placeholder); throw new Error('synthetic-publication-crash');
            }
            return transaction.set(ref as never, data);
          };
          const value = Reflect.get(transaction, operation); return typeof value === 'function' ? value.bind(transaction) : value;
        } })));
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } }) as Firestore;
    await assert.rejects(prepare('crash', { db: crashingDb }), /synthetic-publication-crash/);
    const placeholder = (await appRef.get()).data()!;
    assert.equal(placeholder.cv.fileId, original.cv!.fileId, 'E3-claim-keeps-previous-CV');
    sawStaged = placeholder.preparation.stagedFileIds.length > 1;
    assert(sawStaged, 'F9-upload-recorded-before-publication');
    // A process crash also skips finally. Plant that exact active staged-file state.
    const staged = await storeFile({ db, store: blobStore }, { kind: 'pdf', subjectKey: original.subjectId,
      bytes: tinyPdf(), contentType: 'application/pdf' }); assert(!staged.error);
    await appRef.update({ 'preparation.stagedFileIds': [...placeholder.preparation.stagedFileIds, staged.fileId] });
    const recovered = await prepare('crash', { clock: () => nowMs + 90_001 });
    assert.equal(recovered.status, 'ready');
    for (const id of [original.cv!.fileId, staged.fileId]) assert.equal((await db.doc(`sanad_files/${id}`).get()).data()?.status, 'purged', 'F9-recovery-purges-superseded-and-staged');
    // F9 cleanup remains owned if the worker stops after publication, before old blob deletion.
    await seed('cleanup-crash'); const cleanupOld = await prepare('cleanup-crash');
    await conversationRef(db, 'cleanup-crash').update({ 'state.onboarding.answers.salaryFloorEgp': 987 });
    const cleanupNew = await prepare('cleanup-crash', { blobStore: { ...blobStore, delete: async () => { throw new Error('synthetic-delete-outage'); } } });
    const cleanupRef = db.doc(`${SANAD_TAILORED_COLLECTION}/cleanup-crash_app`);
    assert((await cleanupRef.get()).data()?.cleanupFileIds.includes(cleanupOld.cv!.fileId), 'F9-cleanup-owned-after-publish');
    assert.deepEqual(await prepare('cleanup-crash'), cleanupNew, 'F9-cached-claim-resumes-cleanup');
    assert.equal((await db.doc(`sanad_files/${cleanupOld.cv!.fileId}`).get()).data()?.status, 'purged');
    assert.deepEqual((await cleanupRef.get()).data()?.cleanupFileIds, []);
    await seed('validator');
    const bad = await prepare('validator', { buildBrief: async () => ({ ...brief, subjectInstruction: 'Subject: Invented Subject' }) });
    assert.equal(bad.status, 'blocked'); assert(bad.reasons.includes('validator')); assert(bad.validation!.violations.length > 0);
    await seed('gate-problem');
    const failingGate: ApplicationDeps['gate'] = async () => ({ ok: false, pages: 1, missing: [], extra: [], minFontPt: 10, warnings: [],
      problems: ['pdfjs:clipped', 'engine_disagreement'], disagreement: true,
      engines: { pdfjs: { ok: false, pages: 1, problems: ['clipped'], missing: [], extra: [], minFontPt: 10, warnings: [] },
        poppler: { ok: true, pages: 1, problems: [], missing: [], extra: [], engine: 'poppler', version: 'fixture' } } });
    const problem = await prepare('gate-problem', { gate: failingGate });
    assert(problem.reasons.includes('pdfjs:clipped'));
    const gateProblemRenders = renders, gateProblemGates = gates;
    assert.deepEqual(await prepare('gate-problem'), problem, 'unchanged gate-blocked input is reused on the next tick');
    assert.equal(renders, gateProblemRenders); assert.equal(gates, gateProblemGates);
    const gateMaster = structuredClone(master); gateMaster.version++;
    gateMaster.clauses[0].text = 'Changed Gate Synthetic Name'; finishMaster(gateMaster);
    assert.notEqual(gateMaster.hash, problem.masterHash);
    await db.doc('sanad_cv_masters/gate-problem').update({ current: gateMaster,
      approval: { version: gateMaster.version, hash: gateMaster.hash, atMs: nowMs, inboundId: 'changed-approval' } });
    const gateRetried = await prepare('gate-problem');
    assert.equal(renders, gateProblemRenders + 1); assert.equal(gates, gateProblemGates + 1);
    assert.notEqual(gateRetried.inputHash, problem.inputHash); assert.equal(gateRetried.masterHash, gateMaster.hash);
    assert.equal(gateRetried.status, 'ready', 'an approved master edit retries the PDF gate');
    for (const minutes of [60, 61]) {
      const id = `gate-expiry-${minutes}`; await seed(id);
      // Preparation time, rather than allocation/record creation or the wall clock, starts the reuse window.
      const preparedAtMs = nowMs + 10 * 60_000;
      const blocked = await prepare(id, { gate: failingGate }, preparedAtMs);
      const ref = db.doc(`${SANAD_TAILORED_COLLECTION}/${id}_app`);
      blocked.createdAtMs = nowMs - 24 * 60 * 60_000;
      await ref.update({ createdAtMs: blocked.createdAtMs });
      const beforeRenders = renders, beforeGates = gates, beforePuts = blobStore.calls.put.length;
      assert.deepEqual(await prepare(id, {}, preparedAtMs + 59 * 60_000), blocked, 'gate block is reused at +59 minutes');
      assert.equal(renders, beforeRenders); assert.equal(gates, beforeGates); assert.equal(blobStore.calls.put.length, beforePuts);
      assert.equal((await ref.get()).data()?.updatedAtMs, preparedAtMs, 'cache hits do not extend gate-block reuse');
      const retried = await prepare(id, {}, preparedAtMs + minutes * 60_000);
      assert.equal(retried.inputHash, blocked.inputHash, 'renderer/gate fixes do not change the input hash');
      assert.equal(retried.status, 'ready', `expired gate block picks up a fix at +${minutes} minutes`);
      assert.equal(renders, beforeRenders + 1); assert.equal(gates, beforeGates + 1);
      assert.deepEqual(await prepare(id, {}, preparedAtMs + (minutes + 1) * 60_000), retried);
      assert.equal(renders, beforeRenders + 1, 'the recovered item is rendered only once');
    }
    await seed('fence');
    const fenced = await prepare('fence', { render: async (...args) => {
      await db.doc('sanad_allocations/fence').update({ version: 2 }); return deps.render!(...args);
    } });
    assert.equal(fenced.status, 'blocked'); assert(fenced.reasons.includes('inputs_changed'));
    assert.equal((await db.doc(`${SANAD_FILES_COLLECTION}/${fenced.cv!.fileId}`).get()).data()?.status, 'purged');
    await seed('revoked');
    const revoked = await conversationRef(db, 'revoked').get();
    await db.doc(`${SANAD_FILE_SUBJECTS_COLLECTION}/${revoked.data()!.subjectId}`).set({ revoked: true });
    assert.equal((await prepare('revoked')).status, 'blocked');
    for (const reason of ['retention', 'erasure'] as const) {
      const id = `purge-${reason}`, conv = await seed(id, { old: true });
      assert.equal((await prepare(id)).status, 'ready');
      if (reason === 'erasure') await conversationRef(db, id).update({ subjectId: 'fresh-synthetic-subject', revokedSubjects: [conv.subjectId],
        purge: { dueAtMs: nowMs - 1 }, 'state.erasureRequestedAtMs': nowMs - 1 });
      await purgeConversation({ db, blobStore }, id, reason, nowMs);
      assert((await db.collection(SANAD_TAILORED_COLLECTION).where('convId', '==', id).get()).empty);
    }
    await seed('fresh-purge');
    await conversationRef(db, 'fresh-purge').update({ revokedSubjects: ['retired-synthetic-subject'], purge: { dueAtMs: nowMs - 1 }, 'state.erasureRequestedAtMs': nowMs - 1 });
    // A fresh subject's records remain intact when only the retired subject is erased.
    await db.doc(`${SANAD_TAILORED_COLLECTION}/retired`).set({ convId: 'fresh-purge', subjectId: 'retired-synthetic-subject', status: 'blocked' });
    await purgeConversation({ db, blobStore }, 'fresh-purge', 'erasure', nowMs);
    assert(!(await db.doc(`${SANAD_TAILORED_COLLECTION}/retired`).get()).exists);
    assert((await db.doc(`${SANAD_TAILORED_COLLECTION}/fresh-purge_earlier_0`).get()).exists);
    await seed('model-enabled'); await db.doc('sanad_config/tailor').set({ modelLayer: true });
    const modelBullet = master.sections.experiences[0].bullets[0], rejectedBullet = master.sections.experiences[0].bullets[1];
    const summary = { text: master.clauses.find(c => c.id === master.sections.summary[0])!.text, cites: [master.sections.summary[0]] };
    const modelProvider = fakeProvider({ summary: { sentences: [summary] }, whyMe: summary, bullets: [
      { clauseId: modelBullet, text: master.clauses.find(c => c.id === modelBullet)!.text, cites: [modelBullet] },
      { clauseId: rejectedBullet, text: 'Managed Kubernetes systems.', cites: [rejectedBullet] },
    ] });
    const withModel = await prepare('model-enabled', { modelProviders: [modelProvider] });
    assert.equal(withModel.status, 'ready'); assert.equal(withModel.modelLayer?.promptVersion, MODEL_LAYER_PROMPT_VERSION);
    assert.equal(withModel.modelLayer.decisions.summary.status, 'used');
    assert.equal(withModel.modelLayer.decisions[`bullet:${rejectedBullet}`].status, 'fell_back');
    assert(withModel.modelLayer.decisions[`bullet:${rejectedBullet}`].violations.includes('model_new_content'));
    assert(withModel.email?.body.segments.some(s => s.kind === 'model')); assert.equal(modelProvider.calls.length, 1);
    assert.deepEqual(await prepare('model-enabled', { modelProviders: [modelProvider] }), withModel); assert.equal(modelProvider.calls.length, 1);
    await conversationRef(db, 'model-enabled').update({ 'state.onboarding.answers.salaryFloorEgp': 654321 });
    const modelReused = await prepare('model-enabled', { modelProviders: [modelProvider] });
    assert.equal(modelReused.status, 'ready'); assert.equal(modelReused.selectionHash, withModel.selectionHash); assert.equal(modelProvider.calls.length, 1);
    await db.doc('sanad_config/tailor').set({ modelLayer: false });
    const disabled = await prepare('model-enabled', { modelProviders: [modelProvider] });
    assert.equal(disabled.status, 'ready'); assert(!disabled.email?.body.segments.some(s => s.kind === 'model')); assert.equal(modelProvider.calls.length, 1);
    // Dec 3: legacy masters must compare identically at the initial, claim and publication reads.
    const legacyConv = await seed('legacy-no-activities');
    const legacyPdf = await storeFile({ db, store: blobStore }, { kind: 'pdf', subjectKey: legacyConv.subjectId,
      bytes: Buffer.from(tinyPdf()), contentType: 'application/pdf' });
    assert(!legacyPdf.error);
    const legacyRef = db.doc('sanad_cv_masters/legacy-no-activities');
    const legacyFile = (await db.doc(`${SANAD_FILES_COLLECTION}/${legacyPdf.fileId}`).get()).data()!;
    await legacyRef.update({ pdf: { fileId: legacyPdf.fileId, sha256: legacyFile.sha256, pages: 1, lang: 'en', masterHash: master.hash },
      'current.sections.activities': FieldValue.delete() });
    const legacyTranslator = fakeProvider((req: SanadStructuredRequest<unknown>) => syntheticFidelityVerdicts(req) ?? ({ clauses: JSON.parse(req.user).clauses
      .map((c: { clauseId: string; text: string }) => ({ clauseId: c.clauseId, text: `ترجمة ${c.text}` })) }));
    assert.deepEqual(await ensureMasterTranslation({ db, providers: [legacyTranslator], clock: () => nowMs },
      { convId: 'legacy-no-activities', lang: 'ar' }), { approved: true, outcome: 'auto_approved' });
    const legacyBefore = await legacyRef.get();
    assert(!Object.hasOwn(legacyBefore.data()!.current.sections, 'activities'));
    assert.equal(legacyBefore.data()!.translations.ar.status, 'approved');
    const legacyReady = await prepare('legacy-no-activities', { buildBrief: async () => ({ ...brief, language: 'ar' }) });
    assert.equal(legacyReady.status, 'ready'); assert(legacyReady.cv?.fileId); assert(legacyReady.validation?.ok);
    const legacyAfter = await legacyRef.get();
    assert.deepEqual(legacyAfter.data(), legacyBefore.data(), 'preparation never writes a legacy normalization to the master');
    assert(legacyAfter.updateTime!.isEqual(legacyBefore.updateTime!), 'preparation leaves the master write timestamp unchanged');
    assert.equal((await prepare('legacy-no-activities', { buildBrief: async () => ({ ...brief, language: 'ar' }) })).inputHash,
      legacyReady.inputHash, 'legacy cached preparation uses the same normalized input shape');
    assert.deepEqual((await legacyRef.get()).data(), legacyBefore.data());
    console.log('✓ application readiness, approval/hash invalidation, idempotence, concurrent review counting, answers, gate retries, input fences and purges');
  } finally { await db.terminate(); await deleteApp(app); }
}
main().catch(() => { console.error('Tailored application emulator suite failed'); process.exitCode = 1; });
