import './sanad-test-guard';
import assert from 'node:assert/strict';
import { buildJobBrief, detectJobLanguage, distinctiveTerms, jobTextHash, postVerbatimSpan, checkedInstructions, codeValueBound, exactSubjectSpan } from '../sanad/cv/job-brief';
import { JOB_POST_FIXTURES } from '../sanad/cv/fixtures-posts';
import { fakeProvider, THROW } from '../sanad/llm/fake';
import { memoryBriefDb } from './sanad-cv-brief-helpers';
import type { Firestore } from 'firebase-admin/firestore';
import { prepareApplication } from '../sanad/cv/application';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { validationMaster } from './sanad-cv-validation-helpers';
import { assertReadable, assertWritable } from '../mcp/registry';

async function main() {
  // Stage 2 #3: parser safety flags survive the brief and block both preparation channels.
  const unsafePost = { ...JOB_POST_FIXTURES[0], description: 'To register, remit EGP 300.' };
  for (const flag of ['fee_request', 'scam_signals'] as const) {
    const mem = memoryBriefDb(); mem.put('sanad_postings/unsafe', unsafePost);
    const provider = fakeProvider({ ...unsafePost.golden, feeRequest: flag === 'fee_request',
      scamSignals: flag === 'scam_signals' ? ['Registration payment requested'] : [] });
    // Pre-stage-2 cache: successful parse, same text/prompt, but safety flags were lost.
    mem.put('sanad_job_briefs/unsafe', { postingId: 'unsafe', textHash: jobTextHash(unsafePost.description),
      briefVersion: 'brief-v1', parseVersion: 'parse-v1', parseOk: true, flags: [],
      subjectInstruction: null, requestedFields: [] });
    const brief = await buildJobBrief({ db: mem.db, providers: [provider] }, 'unsafe', { nowMs: 0 });
    assert(brief.parseOk); assert(brief.flags.includes(flag)); assert.equal(brief.briefVersion, 'brief-v1');
    assert((await buildJobBrief({ db: mem.db, providers: [provider] }, 'unsafe', { nowMs: 1 })).flags.includes(flag));
    assert.equal(provider.calls.length, 1, 'unsafe brief cache does not pay for another parse');
    for (const channel of ['email', 'kit'] as const) {
      const master = validationMaster(), rows = new Map<string, Record<string, unknown>>([
        ['sanad_allocations/unsafe', { applicationId: 'unsafe_app', convId: 'unsafe', sourcePostingId: 'unsafe',
          vacancyId: 'unsafe', version: 1, channel, scope: 'test', state: 'reserved' }],
        ['sanad_conversations/unsafe', { subjectId: 'subject', state: { profile: { years: 4 } } }],
        ['sanad_cv_masters/unsafe', { subjectId: 'subject', current: master, status: 'approved',
          approval: { hash: master.hash, version: master.version } }],
        ['sanad_postings/unsafe', unsafePost],
      ]);
      const snapshot = (path?: string) => ({ exists: path !== undefined && rows.has(path),
        data: () => path === undefined ? undefined : rows.get(path), docs: [] });
      const ref = (path: string) => ({ path, get: async () => snapshot(path) });
      const query = { where: () => query, select: () => query, limit: () => query };
      const db = { doc: ref, collection: (name: string) => ({ ...query, doc: (id: string) => ref(`${name}/${id}`) }),
        runTransaction: async <T,>(run: (tx: unknown) => Promise<T>) => run({
          get: async (r: { path?: string }) => snapshot(r.path),
          set: (r: { path: string }, value: Record<string, unknown>) => rows.set(r.path, value),
          update: (r: { path: string }, value: Record<string, unknown>) => rows.set(r.path, { ...rows.get(r.path), ...value }),
        }) } as unknown as Firestore;
      const result = await prepareApplication({ db, blobStore: memoryBlobStore(),
        buildBrief: async () => ({ ...brief, parseOk: false }),
        render: async () => assert.fail('unsafe job must never render') }, { allocId: 'unsafe', nowMs: 0 });
      assert.equal(result.status, 'blocked'); assert.deepEqual(result.reasons, ['job_unsafe']);
      assert.equal(result.cv, null); assert.equal(result.email, null); assert.equal(result.kit, null);
    }
  }
  assert.equal(detectJobLanguage('محاسب ضرائب وفواتير'), 'ar');
  assert.equal(detectJobLanguage('Site Engineer'), 'en');
  assert.equal(detectJobLanguage('مهندس موقع Site Engineer'), 'en');
  assert.equal(detectJobLanguage('مطلوب محاسب عام لديه خبرة في الضرائب jobs@example.com'), 'ar');
  assert.equal(detectJobLanguage('1234'), 'en');
  assert.equal(postVerbatimSpan('اكتب في عنوان الإيميل اسم الوظيفة.', 'اكتب في عنوان الايميل اسم الوظيفه'), 'اكتب في عنوان الإيميل اسم الوظيفة');
  assert.equal(postVerbatimSpan('Subject: Cafe\u0301 analyst', 'subject café analyst'), 'Subject: Cafe\u0301 analyst');
  assert.equal(postVerbatimSpan('Accountant', 'invented'), null);
  for (const fixture of JOB_POST_FIXTURES) {
    const mem = memoryBriefDb(), fake = fakeProvider(fixture.golden);
    mem.put(`sanad_postings/${fixture.id}`, { ...fixture });
    const deps = { db: mem.db, providers: [fake] }, options = { nowMs: 100 };
    const brief = await buildJobBrief(deps, fixture.id, options);
    assert(brief.parseOk); assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].dataClass, 'public');
    assert.equal(brief.language, fixture.id === 'mixed' ? 'ar' : fixture.golden.language);
    if (fixture.id === 'mixed') {
      assert.equal(brief.subjectInstruction, null); assert.equal(brief.requestedFields.length, 0);
      assert(brief.flags.includes('subject_not_verbatim')); assert(brief.flags.includes('field_not_verbatim'));
    } else {
      assert.equal(brief.subjectInstruction, fixture.golden.subjectInstruction);
      assert.deepEqual(brief.requestedFields, fixture.golden.requestedFields);
    }
    if (fixture.confidential) assert.equal(brief.employerName, null);
    const reads = mem.reads[`sanad_job_briefs/${fixture.id}`];
    assert.deepEqual(await buildJobBrief(deps, fixture.id, { nowMs: 200 }), brief);
    assert.equal(mem.reads[`sanad_job_briefs/${fixture.id}`], reads + 1, 'one cache read on hit');
    assert.equal(fake.calls.length, 1, 'cache hit has zero new model calls');
    mem.put(`sanad_postings/${fixture.id}`, { ...fixture, description: fixture.description + ' Revit' });
    const changed = await buildJobBrief(deps, fixture.id, { nowMs: 300 });
    assert.notEqual(changed.textHash, brief.textHash); assert.equal(fake.calls.length, 2);
    assert(changed.keywords.skillIds.includes('revit'));
  }
  const fixture = JOB_POST_FIXTURES[0], mem = memoryBriefDb();
  mem.put('sanad_postings/failure', { ...fixture });
  const failed = await buildJobBrief({ db: mem.db, providers: [fakeProvider(THROW)] }, 'failure', { nowMs: 0 });
  assert.equal(failed.parseOk, false); assert(failed.flags.includes('parse_failed'));
  assert(failed.keywords.skillIds.includes('autocad')); assert(failed.keywords.roleTerms.includes('site engineer'));
  assert.equal(failed.subjectInstruction, null); assert.deepEqual(failed.requestedFields, []);
  mem.put('sanad_postings/truncated', { ...fixture, description: fixture.description + ' x'.repeat(7000) });
  const truncated = await buildJobBrief({ db: mem.db, providers: [] }, 'truncated', { nowMs: 0 });
  assert(truncated.flags.includes('truncated')); assert(truncated.flags.includes('parse_failed'));
  const invented = { ...fixture.golden, subjectInstruction: 'subject: site engineer ref se-12', requestedFields: [
    { kind: 'code', label: 'Quote code SE-12', value: 'SE 12' },
    { kind: 'code', label: 'Quote code SE-12', value: null },
    { kind: 'other', label: 'invented degree', value: null }] };
  mem.put('sanad_postings/invented', { ...fixture });
  const checked = await buildJobBrief({ db: mem.db, providers: [fakeProvider(invented)] }, 'invented', { nowMs: 0 });
  assert.equal(checked.subjectInstruction, null, 'F4-subject-recovery-cannot-change-case-or-punctuation');
  assert(checked.flags.includes('subject_not_verbatim'));
  assert.deepEqual(checked.requestedFields, []); assert(checked.flags.includes('field_not_verbatim'));
  assert.equal(detectJobLanguage('مطلوب محاسب يجيد Excel SAP Oracle IFRS CMA. ابعت السيرة الذاتية على hr@acme.com والإيميل بالعربي.'), 'ar', 'F6-explicit-Arabic');
  assert.equal(detectJobLanguage('مطلوب محاسب يجيد Excel SAP Oracle IFRS CMA. ابعت السيرة الذاتية على hr@acme.com'), 'ar', 'F6-vocabulary-excluded');
  assert.equal(detectJobLanguage('مطلوب محاسب. English CV'), 'en', 'F6-explicit-English');
  assert.equal(detectJobLanguage('اب cd'), 'mixed', 'F6-only-true-tie');
  const flags = new Set<import('../sanad/cv/job-brief').JobBrief['flags'][number]>();
  const rejected = checkedInstructions({ subjectInstruction: null, requestedFields: [{ kind: 'expected_salary', label: 'Expected remuneration', value: null }] },
    'Accountant required. State your expected salary. Send your CV to hr@acme.com.', flags);
  assert.equal(rejected.requestedFields.length, 0); assert(flags.has('field_not_verbatim'), 'F1-unresolved-requirement-marker');
  assert.equal(codeValueBound('Quote code ACC-24. Salary budget 15000 EGP.', 'Quote code ACC-24', '15000'), false, 'F2-code-not-salary');
  assert.equal(codeValueBound('Quote code: ACC-24.', 'Quote code', 'ACC-24'), true, 'F2-code-in-instruction-continuation');
  assert.equal(exactSubjectSpan('Use exactly [ACC-24] as the subject.', '[ACC-24]'), '[ACC-24]', 'F4-exact-punctuation');
  assert.equal(exactSubjectSpan('Use exactly [ACC-24  Engineer] as the subject.', '[ACC-24 Engineer]'), '[ACC-24  Engineer]', 'F4-whitespace-only-recovery');
  assert.equal(exactSubjectSpan('Use exactly [ACC-24] as the subject.', '[ACC 24]'), null, 'F4-no-normalized-punctuation');
  // F5 metadata and F7 parser version are checked even when description hash is unchanged.
  mem.put('sanad_postings/metadata', { ...fixture, employerName: 'Acme' });
  const metaFake = fakeProvider(fixture.golden), metaDeps = { db: mem.db, providers: [metaFake] };
  await buildJobBrief(metaDeps, 'metadata', { nowMs: 1 });
  mem.put('sanad_postings/metadata', { ...fixture, employerName: 'Acme', confidential: true, title: 'Current title' });
  const confidential = await buildJobBrief(metaDeps, 'metadata', { nowMs: 2 });
  assert.equal(confidential.employerName, null, 'F5-confidential-cache'); assert.equal(confidential.title, 'Current title'); assert.equal(metaFake.calls.length, 1);
  mem.put('sanad_job_briefs/metadata', { ...confidential, parseVersion: 'old-prompt' });
  await buildJobBrief(metaDeps, 'metadata', { nowMs: 3 }); assert.equal(metaFake.calls.length, 2, 'F7-prompt-version-invalidates');
  // Dec 17 review: the brief carries the role matching uses (title re-classified), never a stale stored one.
  mem.put('sanad_postings/metadata', { ...fixture, title: 'Call Center Agent', roleId: 'acc_general', track: 'accounting' });
  const reclassified = await buildJobBrief(metaDeps, 'metadata', { nowMs: 4 });
  assert.deepEqual([reclassified.roleIds, reclassified.track], [['cs_agent'], 'customer_service'], 'brief-effective-role');
  const retryMem = memoryBriefDb(), retryFake = fakeProvider(THROW), retryDeps = { db: retryMem.db, providers: [retryFake] };
  retryMem.put('sanad_postings/retry', { ...fixture });
  await buildJobBrief(retryDeps, 'retry', { nowMs: 1 }); const firstAttempts = retryFake.calls.length;
  await buildJobBrief(retryDeps, 'retry', { nowMs: 29 * 60_000 }); assert.equal(retryFake.calls.length, firstAttempts);
  await buildJobBrief(retryDeps, 'retry', { nowMs: 31 * 60_000 }); assert.equal(retryFake.calls.length, firstAttempts * 2, 'F7-retry-after-30-minutes');
  await buildJobBrief(retryDeps, 'retry', { nowMs: 62 * 60_000 });
  await buildJobBrief(retryDeps, 'retry', { nowMs: 93 * 60_000 }); assert.equal(retryFake.calls.length, firstAttempts * 3, 'F7-daily-cap');
  await buildJobBrief(retryDeps, 'retry', { nowMs: 86_400_001 }); assert.equal(retryFake.calls.length, firstAttempts * 4, 'F7-next-day');
  const terms = distinctiveTerms('Specialist AutoCAD', 'the and في من Specialist Revit test@example.com https://example.com/path +20 100 000 0000 12345');
  assert.deepEqual(terms, ['specialist', 'autocad', 'revit']);
  assert.deepEqual(distinctiveTerms('Specialist AutoCAD', 'Revit'), terms);
  assert.equal(distinctiveTerms('', Array.from({ length: 60 }, (_, i) => `term${String.fromCharCode(65 + i % 26)}${String.fromCharCode(65 + Math.floor(i / 26))}`).join(' ')).length, 40);
  assert.equal(jobTextHash('ＡutoCAD \n 1'), jobTextHash('AutoCAD 1'));
  assert.notEqual(jobTextHash('Quote SE-12'), jobTextHash('Quote SE 12'), 'code punctuation invalidates the cache');
  const fullwidth = fixture.description.replace('Quote code SE-12', 'Quote code ＳＥ-12');
  mem.put('sanad_postings/equivalent', { ...fixture, description: fullwidth });
  const literalFake = fakeProvider({ ...fixture.golden, requestedFields: [{ kind: 'code', label: 'Quote code ＳＥ-12', value: 'ＳＥ-12' }] });
  const literalDeps = { db: mem.db, providers: [literalFake] };
  assert.equal((await buildJobBrief(literalDeps, 'equivalent', { nowMs: 0 })).requestedFields.length, 1);
  mem.put('sanad_postings/equivalent', { ...fixture });
  const equivalent = await buildJobBrief(literalDeps, 'equivalent', { nowMs: 1 });
  assert.equal(equivalent.requestedFields.length, 0, 'normalization-equivalent cache hits still verify literal codes');
  assert(equivalent.flags.includes('field_not_verbatim')); assert.equal(literalFake.calls.length, 1);
  assert.deepEqual(assertReadable('sanad_job_briefs').sensitivity, ['INT']); assert.throws(() => assertWritable('sanad_job_briefs'));
  console.log('✓ 8 public briefs: code language/keywords, source spans, failure, truncation, cache and invalidation');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
