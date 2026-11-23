import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { validationMaster, validationBrief } from './sanad-cv-validation-helpers';
import { JOB_POST_FIXTURES } from '../sanad/cv/fixtures-posts';
import { prepareApplication, readTailored, SANAD_TAILORED_COLLECTION, applicationContentHash, type ApplicationDeps } from '../sanad/cv/application';
import { finishMaster } from '../sanad/cv/master';
import { saveMasterVersion, readMaster, setMasterAnswer } from '../sanad/cv/store';
import { ensureConversation, conversationRef } from '../sanad/funnel/store';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { SANAD_FILES_COLLECTION, SANAD_FILE_SUBJECTS_COLLECTION } from '../sanad/storage/files';
import { purgeConversation, RETENTION_DAYS } from '../sanad/funnel/purge';
import { tinyPdf } from './sanad-funnel-fixtures';
import { sanadLog } from '../sanad/redact';
import { fakeProvider } from '../sanad/llm/fake';
import type { SanadStructuredRequest } from '../sanad/llm/types';
import { requestMasterTranslation, reviewMasterTranslation } from '../sanad/cv/translate';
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
  const prepare = (id: string, overrides: Partial<ApplicationDeps> = {}) => prepareApplication({ ...deps, ...overrides }, { allocId: id, nowMs });
  try {
    await db.doc('sanad_test/warmup').get();
    await seed('ready');
    const ready = await prepare('ready');
    assert.equal(ready.status, 'ready'); assert(ready.cv?.fileId); assert(ready.email); assert.equal(ready.kit, null);
    assert.deepEqual(ready.cv.gate.warnings, ['arabic_visual_text_layer']); assert(ready.validation?.ok);
    assert(ready.cv.gate.engines.pdfjs.ok && ready.cv.gate.engines.poppler.ok); assert.equal(ready.cv.gate.disagreement, false);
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
    const nextBrief = { ...brief, subjectInstruction: 'Mechanical Engineer' };
    const edited = await prepare('ready', { buildBrief: async () => nextBrief });
    assert.equal(edited.status, 'ready'); assert.equal(edited.approval, null); assert.notEqual(edited.contentHash, ready.contentHash);
    await seed('unapproved', { approved: false });
    const unapproved = await prepare('unapproved'); assert.equal(unapproved.status, 'blocked'); assert(unapproved.reasons.includes('master_not_approved'));
    const changed = structuredClone(master); changed.version++; changed.clauses[0].text = 'Changed Synthetic Name'; finishMaster(changed);
    assert((await saveMasterVersion(db, 'ready', ready.subjectId, changed, { expectedVersion: 1, nowMs, origin: 'customer_edit' })).ok);
    assert.equal((await readTailored(db, 'ready_app', { master: changed }))?.status, 'stale');
    await seed('answer');
    const salary = { ...brief, requestedFields: [{ kind: 'expected_salary' as const, label: 'expected salary', value: null }] };
    const needs = await prepare('answer', { buildBrief: async () => salary });
    assert.equal(needs.status, 'needs_answer'); assert.equal(needs.needsAnswer[0].kind, 'expected_salary');
    assert(!needs.email?.body.text.includes('987654'));
    assert((await setMasterAnswer(db, 'answer', 'expected_salary', { text: '14000 EGP', atMs: nowMs, inboundId: 'salary' })).ok);
    const answered = await prepare('answer', { buildBrief: async () => salary }); assert.equal(answered.status, 'ready'); assert(answered.email?.body.text.includes('14000 EGP'));
    const doc = await readMaster(db, 'answer'); assert(doc);
    assert((await saveMasterVersion(db, 'answer', doc.subjectId, { ...master, version: 2 }, { expectedVersion: 1, nowMs, origin: 'customer_edit' })).ok);
    assert.equal((await readMaster(db, 'answer'))?.answers.expected_salary?.text, '14000 EGP');
    await seed('unparsed-email'); await seed('unparsed-kit', { channel: 'kit' });
    assert((await prepare('unparsed-email', { buildBrief: async () => ({ ...brief, parseOk: false }) })).reasons.includes('brief_unparsed'));
    const kit = await prepare('unparsed-kit', { buildBrief: async () => ({ ...salary, parseOk: false }) });
    assert.equal(kit.status, 'ready'); assert(kit.kit); assert.equal(kit.kit.applyUrl, 'https://example.com/apply');
    assert.equal((await db.doc(`${SANAD_FILES_COLLECTION}/${kit.cv!.fileId}`).get()).data()?.kind, 'kit');
    await seed('first-three', { earlier: 2 }); await allocation('race-a', 'first-three'); await allocation('race-b', 'first-three');
    const concurrent = await Promise.all([prepare('race-a'), prepare('race-b')]);
    assert(concurrent.every(r => r.status === 'needs_review' && r.reviewReasons.includes('first_three')));
    assert(concurrent.every(r => r.reviewReasons.filter(x => x === 'first_three').length === 1));
    await seed('translation');
    const translation = await prepare('translation', { buildBrief: async () => ({ ...brief, language: 'ar' }) });
    assert.equal(translation.status, 'needs_translation'); assert(translation.reviewReasons.includes('translation'));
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
    await seed('pages'); let pageRenders = 0;
    const over = await prepare('pages', { render: async () => { pageRenders++; return { pdf: Buffer.from(tinyPdf()), pages: 2, squeezed: false, overPageLimit: true }; },
      gate: async () => ({ ok: false, pages: 2, problems: ['too_many_pages'], missing: [], extra: [], minFontPt: 10, warnings: [],
        disagreement: false, engines: {
          pdfjs: { ok: false, pages: 2, problems: ['too_many_pages'], missing: [], extra: [], minFontPt: 10, warnings: [] },
          poppler: { ok: false, pages: 2, problems: ['too_many_pages'], missing: [], extra: [], engine: 'poppler', version: 'fixture' } } }) });
    assert.equal(over.status, 'blocked'); assert(over.reasons.includes('page_limit')); assert.equal(pageRenders, 4);
    await seed('gate-error');
    assert.equal((await prepare('gate-error', { gate: async () => { throw new Error('synthetic'); } })).status, 'blocked');
    await seed('validator');
    const bad = await prepare('validator', { buildBrief: async () => ({ ...brief, subjectInstruction: 'Invented Subject' }) });
    assert.equal(bad.status, 'blocked'); assert(bad.reasons.includes('validator')); assert(bad.validation!.violations.length > 0);
    await seed('gate-problem');
    const problem = await prepare('gate-problem', { gate: async () => ({ ok: false, pages: 1, missing: [], extra: [], minFontPt: 10, warnings: [],
      problems: ['pdfjs:clipped', 'engine_disagreement'], disagreement: true,
      engines: { pdfjs: { ok: false, pages: 1, problems: ['clipped'], missing: [], extra: [], minFontPt: 10, warnings: [] },
        poppler: { ok: true, pages: 1, problems: [], missing: [], extra: [], engine: 'poppler', version: 'fixture' } } }) });
    assert(problem.reasons.includes('pdfjs:clipped'));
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
    console.log('✓ application readiness, approval/hash invalidation, idempotence, concurrent review counting, answers, gate retries, input fences and purges');
  } finally { await db.terminate(); await deleteApp(app); }
}
main().catch(() => { console.error('Tailored application emulator suite failed'); process.exitCode = 1; });
