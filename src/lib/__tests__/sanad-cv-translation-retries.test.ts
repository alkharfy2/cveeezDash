import './sanad-test-guard';
import { syntheticFidelityVerdicts } from './sanad-translation-fidelity-helpers';
import assert from 'node:assert/strict';
import { memoryCvDb } from './sanad-cv-model-fakes';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { rawText } from '../sanad/qa/correction-corpus';
import { masterFromRaw } from '../sanad/cv/extract-master';
import { clauseNeedsTranslation, NAME_FIELD_KINDS, usableClause } from '../sanad/cv/clause-language';
import { approvedMasterTranslations, ensureMasterTranslation, requestMasterTranslation, reviewMasterTranslation,
  translationRepairAttempts, TRANSLATION_PROMPT_VERSION, TRANSLATION_REPAIR_INTERVAL_MS, type MasterTranslation } from '../sanad/cv/translate';
import type { MasterDoc } from '../sanad/cv/store';
import { fakeProvider, THROW } from '../sanad/llm/fake';
import type { SanadStructuredRequest } from '../sanad/llm/types';
import { SanadBudgetDenied } from '../sanad/llm/types';
import { SanadProviderParseError } from '../sanad/llm/providers/http';
import { tailorFromMaster, refreshSelection } from '../sanad/cv/tailor-code';
import { validateTailoredCv, expectedPrintedStrings } from '../sanad/cv/validate-cv';
import { validationBrief } from './sanad-cv-validation-helpers';

async function main() {
  const raw = { ...structuredClone(MASTER_CV_FIXTURES[3].golden), name: 'Synthetic Person', headline: 'Accountant',
    summary: ['Reviewed files'], experiences: [], education: [{ degree: 'بكالوريوس', field: null, institution: 'Paper University', dates: '2020', notes: [] }],
    certifications: [], courses: [{ name: 'Python Foundations', provider: 'Coursera', date: '2024' }], activities: [],
    skills: [], languages: [], projects: [], contact: { email: 'synthetic@example.test', phone: '+20 100 000 0000', location: null, links: [] } };
  const extracted = masterFromRaw(raw, { kinds: ['text'], textLayer: true, promptVersion: 'fixture' }, rawText(raw), true);
  assert(extracted.ok); const master = extracted.master, summaryId = master.sections.summary[0];
  const base = master.clauses[0];
  for (const kind of [...NAME_FIELD_KINDS, 'course_name'] as const) {
    const latin = { ...base, kind, text: 'Université Example (2024) / A&B', lang: 'en' as const };
    assert(!clauseNeedsTranslation(latin, 'ar'), kind);
    assert.equal(usableClause(latin, 'ar')?.text, latin.text);
    assert(!clauseNeedsTranslation(latin, 'en'));
    assert(clauseNeedsTranslation({ ...latin, text: 'جامعة افتراضية', lang: 'ar' }, 'en'), 'English still needs transliteration');
    assert(clauseNeedsTranslation({ ...latin, text: 'Example جامعة', lang: 'en' }, 'ar'), 'mixed names still need translation');
  }
  const values: Record<string, string> = { Accountant: 'محاسب', 'Reviewed files': 'راجعت الملفات' };
  const goodOutput = (req: SanadStructuredRequest<unknown>) => syntheticFidelityVerdicts(req) ?? ({ clauses: JSON.parse(req.user).clauses.map((c: { clauseId: string; text: string }) =>
    ({ clauseId: c.clauseId, text: values[c.text] })) });
  const good: MasterTranslation = { masterHash: master.hash, promptVersion: TRANSLATION_PROMPT_VERSION,
    clauses: Object.fromEntries(master.clauses.filter(c => clauseNeedsTranslation(c, 'ar')).map(c => [c.id, { text: values[c.text], checks: [] }])),
    status: 'approved', reviewedBy: 'synthetic-admin', reviewedAtMs: 10, createdAtMs: 1 };
  const extraId = master.sections.name!;
  good.clauses[extraId] = { text: 'obsolete unchecked extra', checks: ['latin_token_missing'] };
  for (const clause of master.clauses.filter(c => ['edu_institution', 'course_name', 'course_provider'].includes(c.kind)))
    good.clauses[clause.id] = { text: 'obsolete unchecked extra', checks: ['latin_token_missing'] };
  const stored = { current: master, subjectId: 'synthetic-subject', translations: { ar: good } };
  const mem = memoryCvDb({ 'sanad_cv_masters/retries': stored }), args = { convId: 'retries', lang: 'ar' as const };
  const read = () => mem.docs.get('sanad_cv_masters/retries') as unknown as MasterDoc;
  const approved = approvedMasterTranslations(read(), 'ar');
  assert.equal(approved[summaryId].text, 'راجعت الملفات'); assert(!approved[extraId], 'ignore obsolete clause ids');
  const selection = tailorFromMaster(master, { ...validationBrief(), language: 'ar' }, { years: 1 });
  selection.lang = 'ar'; refreshSelection(selection, master);
  assert(validateTailoredCv({ master, selection, lang: 'ar', approvedTranslations: approved }).ok);
  const printed = expectedPrintedStrings(master, selection, 'ar', approved);
  assert(printed.includes('Paper University')); assert(printed.includes('Python Foundations'));
  const unused = fakeProvider({});
  assert((await requestMasterTranslation({ db: mem.db, providers: [unused] }, args)).ok);
  assert.equal(unused.calls.length, 0, 'superset passes translationComplete without paying again');
  assert((await reviewMasterTranslation(mem.db, { ...args, masterHash: master.hash, decision: 'approve', by: 'synthetic-admin',
    edits: { [extraId]: 'ignored legacy edit' } })).ok);
  assert(!read().translations!.ar!.clauses[extraId], 'review ignores and prunes obsolete clauses');
  const missing = structuredClone(stored); delete missing.translations.ar.clauses[summaryId];
  mem.docs.set('sanad_cv_masters/retries', missing);
  assert.deepEqual(approvedMasterTranslations(read(), 'ar'), {});
  const rejected = await reviewMasterTranslation(mem.db, { ...args, masterHash: master.hash, decision: 'approve', by: 'sanad:auto' });
  assert(!rejected.ok && rejected.error === 'translation_clause_mismatch');
  const requestedMissing = await requestMasterTranslation({ db: mem.db, providers: [fakeProvider({ clauses: [] })] }, args);
  assert(!requestedMissing.ok && requestedMissing.error === 'translation_clause_mismatch', 'missing id fails translationComplete');
  // S1#9: completed-but-malformed initial answers are bounded like repairs (cooldown + cap); outages spend nothing.
  const fresh = structuredClone(missing) as typeof missing & { translationFailures?: unknown };
  delete fresh.translationFailures; // the memory db mutates seeded objects: drop the earlier call's record
  mem.docs.set('sanad_cv_masters/retries', fresh);
  const malformed = fakeProvider({ clauses: [] }), start = 5_000_000;
  const ask = (atMs: number, provider = malformed) => requestMasterTranslation({ db: mem.db, providers: [provider], clock: () => atMs }, args);
  const outage = fakeProvider(THROW);
  assert.equal((await ask(start, outage)).ok, false);
  for (let i = 0; i < 3; i++) {
    const r = await ask(start + i * TRANSLATION_REPAIR_INTERVAL_MS);
    assert(!r.ok && r.error === 'translation_clause_mismatch', `malformed attempt ${i + 1}`);
    if (i === 0) {
      const early = await ask(start + 60_000);
      assert(!early.ok && early.error === 'translation_cooldown');
    }
  }
  assert.equal(malformed.calls.length, 3, 'the outage spent no attempt and the cooldown call paid nothing');
  const exhausted = await ask(start + 30 * TRANSLATION_REPAIR_INTERVAL_MS);
  assert(!exhausted.ok && exhausted.error === 'translation_attempts_exhausted'); assert.equal(malformed.calls.length, 3);

  const pending = { ...structuredClone(good), status: 'pending_review' as const, reviewedBy: null, reviewedAtMs: null };
  pending.clauses[summaryId] = { text: 'راجعت الملفات 99', checks: ['digits_changed'] };
  function seed(t = pending) { mem.docs.set('sanad_cv_masters/retries', { ...stored, translations: { ar: structuredClone(t) } }); }
  const history = () => translationRepairAttempts(read().translations!.ar!);
  let at = 1_000;
  const badOutput = (req: SanadStructuredRequest<unknown>) => ({ clauses: JSON.parse(req.user).clauses.map((c: { clauseId: string }) =>
    ({ clauseId: c.clauseId, text: 'راجعت الملفات 99' })) });
  const a = fakeProvider(badOutput, { id: 'provider-a' }), b = fakeProvider(badOutput, { id: 'provider-b' });
  const ensure = (providers = [a, b]) => ensureMasterTranslation({ db: mem.db, providers, clock: () => at }, args);
  seed();
  assert.equal((await ensure()).outcome, 'checks_failed'); assert.equal(history().length, 1);
  assert.equal(a.calls.length, 1); assert.equal(b.calls.length, 0, 'first repair prefers the configured primary');
  at += TRANSLATION_REPAIR_INTERVAL_MS - 1; await ensure();
  assert.equal(history().length, 1); assert.equal(a.calls.length + b.calls.length, 1);
  at++; await ensure(); assert.equal(history().length, 2); assert.equal(b.calls.length, 1, 'attempt 2 prefers the other provider');
  at += TRANSLATION_REPAIR_INTERVAL_MS; await ensure(); assert.equal(history().length, 3); assert.equal(a.calls.length, 2);
  at += TRANSLATION_REPAIR_INTERVAL_MS * 10; await ensure();
  assert.equal(history().length, 3); assert.equal(a.calls.length + b.calls.length, 3, 'cap holds across later ticks');
  assert.equal(read().translations!.ar!.status, 'pending_review');
  const incompleteSpent = { ...structuredClone(pending), repairAttempts: structuredClone(history()) };
  delete incompleteSpent.clauses[summaryId]; seed(incompleteSpent);
  const regenerated = fakeProvider(badOutput);
  await ensure([regenerated]);
  assert.equal(history().length, 3, 'regenerating missing ids cannot reset the same-hash repair cap');
  assert.equal(regenerated.calls.length, 1, 'only cache regeneration runs; a fourth repair is refused');

  for (const failure of [THROW, () => { throw new Error('Sanad provider timeout'); }, () => { throw new SanadBudgetDenied('cap'); }]) {
    seed(); await ensure([fakeProvider(failure)]); assert.equal(history().length, 0, 'outage/timeout/cap spends no attempt');
    assert.equal((await ensure([fakeProvider(goodOutput)])).approved, true, 'next tick can retry immediately');
  }
  seed(); await ensure([a]); const firstAttempt = structuredClone(history());
  at += TRANSLATION_REPAIR_INTERVAL_MS;
  await ensure([fakeProvider(THROW)]); assert.deepEqual(history(), firstAttempt, 'a later outage preserves earlier completed attempts');
  assert.equal((await ensure([fakeProvider(goodOutput)])).approved, true); assert.equal(history().length, 2);
  seed();
  mem.docs.get('sanad_cv_masters/retries')!.translationRequests = { ar: { token: 'crashed-worker', masterHash: master.hash, untilMs: at + 90_000 } };
  assert.equal((await ensure([fakeProvider(goodOutput)])).outcome, 'translation_busy'); assert.equal(history().length, 0);
  at += 90_001;
  assert.equal((await ensure([fakeProvider(goodOutput)])).approved, true); assert.equal(history().length, 1, 'expired crash lease never spends an attempt');
  seed();
  let releaseOutput!: () => void, entered!: () => void;
  const modelEntered = new Promise<void>(resolve => { entered = resolve; });
  const outputReady = new Promise<void>(resolve => { releaseOutput = resolve; });
  const underlying = fakeProvider(goodOutput);
  const slow = { ...underlying, async structured(req: SanadStructuredRequest<unknown>) {
    entered(); await outputReady; return underlying.structured(req);
  } };
  const repairing = ensureMasterTranslation({ db: mem.db, providers: [slow], clock: () => at }, args);
  await modelEntered; at++;
  assert.equal((await ensure([fakeProvider(goodOutput)])).outcome, 'translation_busy');
  releaseOutput(); assert.equal((await repairing).approved, true);
  assert.equal(history().length, 1, 'concurrent rechecks do not discard a repair or spend an extra attempt');
  assert.equal(underlying.calls.length, 2);
  const qualifier = structuredClone(pending);
  qualifier.clauses[summaryId] = { text: 'راجعت الملفات بشكل أساسي', checks: [] };
  seed(qualifier);
  const polarityRepair = fakeProvider((req: SanadStructuredRequest<unknown>) => {
    if (req.label === 'sanad.cv-translate-repair') assert(JSON.parse(req.user).clauses[0].checks.includes('polarity_changed'));
    return goodOutput(req);
  });
  assert.equal((await ensure([polarityRepair])).approved, true, 'repair also addresses the strict automatic polarity check');
  for (const malformed of [{ broken: true }, { clauses: [] }, () => { throw new SanadProviderParseError(); }]) {
    seed(); await ensure([fakeProvider(malformed)]); assert.equal(history().length, 1, 'malformed output consumes an attempt');
  }
  for (const reason of ['max_tokens', 'unparseable'] as const) {
    seed();
    await ensure([{ ...fakeProvider(null), async structured() { return { json: null, noAnswer: true as const, reason }; } }]);
    assert.equal(history().length, 1, 'truncated/unparseable model output consumes an attempt');
  }
  const legacy = { ...pending, repairAttemptedAtMs: at };
  seed(legacy); await ensure([fakeProvider(goodOutput)]); assert.equal(history().length, 1);
  at += TRANSLATION_REPAIR_INTERVAL_MS;
  assert.equal((await ensure([fakeProvider(goodOutput)])).approved, true);
  assert.equal(history().length, 2); assert.equal(history()[0].atMs, legacy.repairAttemptedAtMs);
  // S1#10: text repairs spent and the fidelity reviewer was down → the review alone retries on the interval.
  const spent = { ...structuredClone(good), status: 'pending_review' as const, reviewedBy: null, reviewedAtMs: null,
    repairAttempts: [3, 2, 1].map(i => ({ atMs: at - i * TRANSLATION_REPAIR_INTERVAL_MS, provider: 'provider-a' })) };
  seed(spent);
  const fidelityDown = fakeProvider((req: SanadStructuredRequest<unknown>) => {
    if (syntheticFidelityVerdicts(req)) throw new Error('Sanad provider timeout');
    return goodOutput(req);
  });
  assert.equal((await ensure([fidelityDown])).approved, false);
  assert(Object.values(read().translations!.ar!.clauses).some(c => c.checks.includes('fidelity_unverified')), 'outage leaves the verdict missing');
  const healthy = fakeProvider(goodOutput);
  assert.equal((await ensure([healthy])).outcome, 'checks_failed'); assert.equal(healthy.calls.length, 0, 'no retry before the interval');
  at += TRANSLATION_REPAIR_INTERVAL_MS;
  assert.equal((await ensure([healthy])).approved, true, 'a recovered reviewer approves without a text repair');
  assert.equal(history().length, 3, 'the text-repair cap is untouched');
  console.log('✓ Latin names, stored supersets, missing ids, bounded spaced repairs, provider rotation, outages and legacy attempts');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
