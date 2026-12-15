import './sanad-test-guard';
import { syntheticFidelityVerdicts } from './sanad-translation-fidelity-helpers';
import assert from 'node:assert/strict';
import { rawText } from '../sanad/qa/correction-corpus';
import { masterFromRaw } from '../sanad/cv/extract-master';
import { validateMaster } from '../sanad/cv/master';
import { storedMasterDoc, type MasterDoc } from '../sanad/cv/store';
import { clauseNeedsTranslation, usableClause } from '../sanad/cv/clause-language';
import { approvedMasterTranslations, ensureMasterTranslation, requestMasterTranslation, TRANSLATION_PROMPT_VERSION } from '../sanad/cv/translate';
import { tailorFromMaster } from '../sanad/cv/tailor-code';
import { selectionToCvV2 } from '../sanad/cv/selection-to-cv';
import { expectedPrintedStrings, validateTailoredCv } from '../sanad/cv/validate-cv';
import { correctionLanguageMismatch } from '../sanad/cv/correction-values';
import { applyMasterCorrection } from '../sanad/cv/correct-master';
import type { Clause, ClauseKind, MasterCv } from '../sanad/cv/types';
import type { MasterRaw } from '../sanad/cv/wire';
import { fakeProvider } from '../sanad/llm/fake';
import type { SanadStructuredRequest } from '../sanad/llm/types';
import { memoryCvDb } from './sanad-cv-model-fakes';
import { validationBrief, validationMaster } from './sanad-cv-validation-helpers';
import { productionCases, replay } from './sanad-correction-production-helpers';
import { CORRECTION_CORPUS } from '../sanad/qa/correction-corpus';

function freezeDeep(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  Object.values(value).forEach(freezeDeep); Object.freeze(value);
}

async function main() {
  for (const legacy of [false, true]) {
    const master = validationMaster();
    if (legacy) delete (master.sections as Partial<MasterCv['sections']>).activities;
    const before = structuredClone(master); freezeDeep(master);
    assert.deepEqual(validateMaster(master), [], 'frozen masters validate without mutations');
    const selection = tailorFromMaster(master, validationBrief(), { years: 5 });
    assert.deepEqual(selection.sections.activities, []);
    assert.deepEqual(master, before, 'validation and tailoring leave the source unchanged');
    const rawDoc = { current: master };
    freezeDeep(rawDoc);
    assert.deepEqual(storedMasterDoc(rawDoc)?.current.sections.activities, []);
    assert.deepEqual(rawDoc.current, before, 'read normalization never changes a snapshot');
  }

  const courseText = 'Python Tableau Business Analytics أساسيات عملية';
  const raw: MasterRaw = { isCv: true, name: 'شخص افتراضي', headline: 'محاسب', summary: ['راجعت الملفات'],
    contact: { email: 'synthetic@example.com', phone: null, location: null, links: [] },
    experiences: [], education: [], certifications: [], activities: [], skills: [], languages: [], projects: [],
    courses: [{ name: courseText, provider: null, date: null }] };
  const extracted = masterFromRaw(raw, { kinds: ['text'], textLayer: true, promptVersion: 'fixture' }, rawText(raw), true);
  assert(extracted.ok); const master = extracted.master;
  assert.equal(master.lang, 'ar');
  const course = master.clauses.find(c => c.kind === 'course_name')!;
  assert.equal(course.lang, 'en', 'Latin-majority course reproduces the production detection');
  assert(clauseNeedsTranslation(course, 'en'));
  assert.equal(usableClause(course, 'en'), null, 'mixed source cannot be used as English');
  const selection = tailorFromMaster(master, { ...validationBrief(), language: 'en' }, { years: 5 });
  assert(selection.needsTranslation.includes(course.id));
  const values: Record<string, string> = { 'شخص افتراضي': 'Synthetic Person', 'محاسب': 'Accountant',
    'راجعت الملفات': 'Reviewed files', [courseText]: 'Python Tableau Business Analytics practical basics' };
  const incomplete = { masterHash: master.hash, promptVersion: TRANSLATION_PROMPT_VERSION,
    status: 'approved' as const, reviewedBy: 'fixture', reviewedAtMs: 1, createdAtMs: 0,
    clauses: Object.fromEntries(master.clauses.filter(c => c.lang === 'ar').map(c => [c.id, { text: values[c.text], checks: [] }])) };
  const doc = { current: master, subjectId: 'synthetic-subject', translations: { en: incomplete } } as unknown as MasterDoc;
  assert.deepEqual(approvedMasterTranslations(doc, 'en'), {}, 'old approval missing the mixed clause is incomplete');
  const mem = memoryCvDb({ 'sanad_cv_masters/mixed-course': doc as unknown as Record<string, unknown> });
  const provider = fakeProvider((req: SanadStructuredRequest<unknown>) => syntheticFidelityVerdicts(req) ?? ({ clauses: JSON.parse(req.user).clauses
    .map((c: { clauseId: string; text: string }) => ({ clauseId: c.clauseId, text: values[c.text] })) }));
  const input = { convId: 'mixed-course', lang: 'en' as const };
  const requested = await requestMasterTranslation({ db: mem.db, providers: [provider] }, input);
  assert(requested.ok); assert.equal(requested.translation.status, 'pending_review', 'new requirement goes through approval');
  assert.equal(requested.translation.clauses[course.id].text, values[courseText]);
  assert.equal(provider.calls.length, 1, 'incomplete approved cache is regenerated');
  // The digest ensure path must also notice a previously approved but incomplete translation.
  mem.docs.set('sanad_cv_masters/mixed-course', structuredClone(doc) as unknown as Record<string, unknown>);
  assert.deepEqual(await ensureMasterTranslation({ db: mem.db, providers: [provider] }, input),
    { approved: true, outcome: 'auto_approved' });
  const complete = storedMasterDoc(mem.docs.get('sanad_cv_masters/mixed-course'))!;
  const translations = approvedMasterTranslations(complete, 'en');
  assert.equal(translations[course.id].text, values[courseText]);
  assert(validateTailoredCv({ master, selection, lang: 'en', approvedTranslations: translations }).ok);
  const mapping = selectionToCvV2(master, selection.sections, 'en', { approvedTranslations: translations });
  const arabic = /(?=\p{Script=Arabic})\p{L}/u;
  assert(!arabic.test(JSON.stringify(mapping.profile)), 'English mapping contains no Arabic letters');
  assert(expectedPrintedStrings(master, selection, 'en', translations).every(text => !arabic.test(text)));
  assert.equal(mapping.profile.courses[0].name.en, values[courseText], 'all Latin tokens remain literal');
  for (const lang of ['ar', 'en'] as const) {
    const tool = { ...course, kind: 'skill' as const, text: 'AutoCAD', lang };
    assert(!clauseNeedsTranslation(tool, 'ar'), 'Latin tool names remain literal for Arabic with either language label');
    assert.equal(usableClause(tool, 'ar')?.text, 'AutoCAD');
  }
  assert(!clauseNeedsTranslation({ ...course, kind: 'skill', text: 'Python Tableau', lang: 'ar' }, 'ar'));

  const names: [ClauseKind, string][] = [
    ['skill', 'Python'], ['cert_name', 'PMP'], ['course_name', 'Python Foundations'], ['course_provider', 'Coursera'],
    ['activity_name', 'Student Ambassador'], ['activity_organization', 'Paper Club'], ['exp_company', 'Paper Labs'],
    ['edu_institution', 'Paper University'], ['project_name', 'Paper Dashboard'], ['link', 'https://example.com/cv'],
    ['email', 'updated@example.com'], ['language_name', 'French'],
  ];
  const prose: ClauseKind[] = ['summary', 'exp_bullet', 'edu_note', 'project_desc', 'headline', 'exp_title'];
  for (const [kind, text] of names) assert(!correctionLanguageMismatch(text, 'ar', kind), kind);
  for (const kind of prose) assert(correctionLanguageMismatch('Reviewed reports', 'ar', kind), kind);
  // Exercise replacement validation for every allowed kind, preserving verbatim and target binding.
  const allRaw: MasterRaw = { ...raw, courses: [{ name: 'دورة محاسبة', provider: 'معهد التدريب', date: null }],
    contact: { ...raw.contact, links: ['https://example.com/old'] },
    experiences: [{ title: 'محاسب مساعد', company: 'شركة الورق', location: null, dates: null, bullets: ['أعددت التقارير'] }],
    education: [{ degree: 'بكالوريوس محاسبة', field: null, institution: 'جامعة الورق', dates: null, notes: ['درست المحاسبة'] }],
    certifications: [{ name: 'شهادة المحاسبة', issuer: null, date: null }],
    activities: [{ name: 'سفير طلابي', organization: 'نادي الورق', date: null }],
    skills: ['تحليل البيانات'], languages: [{ name: 'العربية', level: null }],
    projects: [{ name: 'مشروع الورق', description: 'أعددت لوحة التقارير' }] };
  const all = masterFromRaw(allRaw, master.source, rawText(allRaw), true); assert(all.ok);
  for (const [kind, value] of names) {
    const old: Clause = all.master.clauses.find(c => c.kind === kind)!; assert(old, kind);
    const corrected = await applyMasterCorrection({ providers: [fakeProvider({ ops: [{ op: 'replace', clauseId: old.id, text: value }] })],
      readFile: async () => null }, all.master, `${old.text}\n${value}`, { dataClass: 'customer' });
    assert(corrected.ok, kind); assert(!corrected.languageAsk, kind);
    const clause: Clause = corrected.master.clauses.find(c => c.id === old.id)!;
    assert.equal(clause.text, value, kind); assert.equal(clause.verbatim, true, kind);
    assert.deepEqual(validateMaster(corrected.master), [], kind);
  }
  for (const kind of prose) {
    const old: Clause = all.master.clauses.find(c => c.kind === kind)!;
    const corrected = await applyMasterCorrection({ providers: [fakeProvider({ ops: [{ op: 'replace', clauseId: old.id, text: 'Reviewed reports' }] })],
      readFile: async () => null }, all.master, `${old.text}\nReviewed reports`, { dataClass: 'customer' });
    assert(corrected.ok && corrected.languageAsk, kind); assert.deepEqual(corrected.master, all.master, kind);
  }
  for (const id of ['accountant-skills', 'accountant-multi', 'mixed-skills']) {
    const test = productionCases.find(c => c.id === id) ?? { ...CORRECTION_CORPUS.find(c => c.id === id)!,
      ops: productionCases.find(c => c.id === 'accountant-skills')!.ops };
    const result = await replay(test);
    assert(result.outcome?.ok, id); assert.equal(result.asks.length, 0, id);
    assert(!result.outcome.languageAsk, id); assert.deepEqual(validateMaster(result.after), [], id);
    for (const value of id.endsWith('multi') ? ['Git'] : ['Python', 'Tableau'])
      assert(result.after.clauses.some(c => c.kind === 'skill' && c.text === value), `${id}: ${value}`);
  }
  console.log('✓ Dec 3 regressions: immutable legacy masters, mixed course translation/cache, Latin name corrections and production ops');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
