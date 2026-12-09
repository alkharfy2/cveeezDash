import './sanad-test-guard';
import assert from 'node:assert/strict';
import { sanadLog } from '../sanad/redact';
import { masterFromRaw } from '../sanad/cv/extract-master';
import { finishMaster } from '../sanad/cv/master';
import type { MasterRaw } from '../sanad/cv/wire';
import { verbatimChecker } from '../sanad/cv/verbatim';
import { applyMasterCorrection } from '../sanad/cv/correct-master';
import { applyCorrectionOps, correctionTargetsBound, type CorrectionOp } from '../sanad/cv/correct-ops';
import { fakeProvider } from '../sanad/llm/fake';
import { checkedInstructions, codeValueBound, type JobBrief } from '../sanad/cv/job-brief';
import { literalSubject, subjectSegments } from '../sanad/cv/requested';
import { composed, type Segment } from '../sanad/cv/segments';
import { validateComposed } from '../sanad/cv/validate';
import { validateModelPiece } from '../sanad/cv/model-piece';
import { tailorFromMaster } from '../sanad/cv/tailor-code';
import { validationMaster, validationBrief } from './sanad-cv-validation-helpers';

const sourceInfo = { kinds: ['text' as const], textLayer: true, promptVersion: 'round2-fixture' };
const compactRaw = (): MasterRaw => ({
  isCv: true, activities: [], name: 'Ali Salem', headline: null, summary: [],
  contact: { email: null, phone: null, location: null, links: [] },
  experiences: [
    { title: 'Junior Engineer', company: 'SmallCo', dates: '2019-2020', location: null, bullets: [] },
    { title: 'Senior Engineer', company: 'LargeCo', dates: '2021-2024', location: null, bullets: [] },
  ],
  education: [
    { degree: 'Bachelor of Engineering', institution: 'SmallUni', dates: '2015', field: null, notes: [] },
    { degree: 'Master of Engineering', institution: 'LargeUni', dates: '2017', field: null, notes: [] },
  ], certifications: [], courses: [], skills: [], languages: [], projects: [],
});
const compactSource = 'Ali Salem\nJunior Engineer | SmallCo | 2019-2020\nSenior Engineer | LargeCo | 2021-2024'
  + '\nBachelor of Engineering | SmallUni | 2015\nMaster of Engineering | LargeUni | 2017';

function N1_compact_rows_bind_companies_institutions_and_dates() {
  for (const reverse of [false, true]) {
    const raw = compactRaw();
    if (reverse) { raw.experiences.reverse(); raw.education.reverse(); }
    const result = masterFromRaw(raw, sourceInfo, compactSource, true);
    assert(result.ok); assert(result.master.clauses.every(c => c.verbatim === true), 'N1-compact-order-control');
  }
  const nestedTitle = compactRaw(); nestedTitle.experiences[0].title = 'Engineer';
  const nested = masterFromRaw(nestedTitle, sourceInfo, compactSource.replace('Junior Engineer', 'Engineer'), true);
  assert(nested.ok); assert(nested.master.clauses.every(c => c.verbatim === true), 'N1-full-title-field-control');
  for (const field of ['company', 'exp_dates', 'institution', 'edu_dates'] as const) {
    const raw = compactRaw(), experience = field === 'company' || field === 'exp_dates';
    if (field === 'company') [raw.experiences[0].company, raw.experiences[1].company] = [raw.experiences[1].company, raw.experiences[0].company];
    if (field === 'exp_dates') [raw.experiences[0].dates, raw.experiences[1].dates] = [raw.experiences[1].dates, raw.experiences[0].dates];
    if (field === 'institution') [raw.education[0].institution, raw.education[1].institution] = [raw.education[1].institution, raw.education[0].institution];
    if (field === 'edu_dates') [raw.education[0].dates, raw.education[1].dates] = [raw.education[1].dates, raw.education[0].dates];
    // Extra clauses verify independently, but must lose verification with their swapped item.
    for (const x of raw.experiences) { x.location = 'Cairo'; x.bullets = ['Reviewed drawings.']; }
    for (const x of raw.education) { x.field = 'Engineering'; x.notes = ['Completed coursework.']; }
    // Dependent lines sit inside their own rows: provenance binds a bullet/note to its record
    // (ADV-extract-1), so a detached trailing block proves nothing about either item.
    const nestedSource = compactSource
      .replace(/(\| 20\d\d-20\d\d)(?=\n|$)/gu, '$1\nCairo\nReviewed drawings.')
      .replace(/(Uni \| 20\d\d)(?=\n|$)/gu, '$1\nEngineering\nCompleted coursework.');
    const result = masterFromRaw(raw, sourceInfo, nestedSource, true);
    assert(result.ok); assert(result.master.reviewRequired, `N1-${field}-review`);
    assert(result.master.clauses.filter(c => c.kind.startsWith(experience ? 'exp_' : 'edu_'))
      .every(c => c.verbatim === false), `N1-${field}-every-item-clause-rejected`);
    assert(result.master.clauses.filter(c => c.kind.startsWith(experience ? 'edu_' : 'exp_'))
      .every(c => c.verbatim === true), `N1-${field}-unaffected-section`);
  }
}

function N2_summary_never_authorizes_titles_or_degrees() {
  const master = validationMaster(), brief = validationBrief(3), summaryId = master.sections.summary[0];
  const summary = master.clauses.find(c => c.id === summaryId)!;
  const check = (text: string, cites: string[], kind: 'summary' | 'whyMe') => validateModelPiece(
    { text, cites, lang: 'en', ok: true, violations: [], ...(kind === 'summary' ? { sentences: [{ text, cites }] } : {}) },
    { master, selection: tailorFromMaster(master, brief, { years: 5 }), brief, lang: 'en', kind });
  for (const [source, output] of [
    ['Supported the sales lead.', 'I worked as a sales lead.'],
    ['Supported a Master.', 'Master.'],
  ]) {
    summary.text = source; finishMaster(master);
    const result = check(output, [summaryId], 'whyMe');
    assert.equal(result.ok, false, 'N2-summary-title-or-degree-rejected');
    assert(result.violations.includes('model_new_content')); assert(result.violations.includes('uncovered_claim'));
  }
  summary.text = 'Senior Site Engineer.'; finishMaster(master);
  assert.equal(check(summary.text, [summaryId], 'summary').ok, false, 'N2-summary-repeat-still-needs-title');
  const titleId = master.sections.experiences.find(x => x.id === 'x1')!.title;
  assert(check(summary.text, [summaryId, titleId], 'summary').ok, 'N2-model-summary-cites-experience-title');
  const headline = master.clauses.find(c => c.id === master.sections.headline)!;
  headline.text = 'Senior Site Engineer'; finishMaster(master);
  assert(check(summary.text, [summaryId, headline.id], 'summary').ok, 'N2-model-summary-cites-headline');
}

function N3_attached_qualifiers_survive_whole_field_matching() {
  const qualifiers = ['in progress', 'ongoing', 'expected', 'candidate', 'pending', 'studying', 'pursuing',
    'incomplete', 'not completed', 'part', 'level', 'جاري', 'جارى', 'قيد', 'متوقع', 'حاليا', 'حالياً',
    'تحت الدراسة', 'لم يكتمل', 'مستوى', 'جزء'];
  for (const kind of ['cert_name', 'course_name', 'edu_degree', 'exp_title', 'headline'] as const) {
    for (const qualifier of qualifiers) {
      const full = `CMA (${qualifier})`;
      assert.equal(verbatimChecker(full, true)('CMA', kind), false, `N3-${kind}-omitted-qualifier`);
      assert.equal(verbatimChecker(full, true)(full, kind), true, `N3-${kind}-qualifier-retained`);
    }
    assert.equal(verbatimChecker('CMA — in progress', true)('CMA', kind), false, `N3-${kind}-dash`);
    assert.equal(verbatimChecker('CMA\nOther course (in progress)', true)('CMA', kind), true, `N3-${kind}-next-line`);
    assert.equal(verbatimChecker('CMA (partnership leveling)', true)('CMA', kind), true, `N3-${kind}-whole-words`);
  }
  assert.equal(verbatimChecker('Bachelor of Commerce (Accounting)', true)('Bachelor of Commerce', 'edu_degree'), true, 'N3-specialism-control');
}

async function N4_shared_words_do_not_bind_correction_targets() {
  const raw = compactRaw(); raw.name = null; raw.education = [];
  raw.experiences[0].company = 'ABC Construction'; raw.experiences[1].company = 'XYZ Construction';
  const extracted = masterFromRaw(raw, sourceInfo, compactSource.replace('SmallCo', 'ABC Construction').replace('LargeCo', 'XYZ Construction'), true);
  assert(extracted.ok); const master = extracted.master, original = structuredClone(master);
  assert.equal(master.sections.experiences.find(x => x.id === 'x1')!.company, 'c2'); assert.equal(master.sections.experiences.find(x => x.id === 'x2')!.company, 'c5');
  const message = 'Change ABC Construction to NewCo';
  for (const op of [{ op: 'replace', clauseId: 'c5', text: 'NewCo' }, { op: 'delete', clauseId: 'c5' }] as CorrectionOp[]) {
    assert.equal(correctionTargetsBound(master, [op], message), false, 'N4-shared-word-unbound');
    const detached = structuredClone(master);
    assert.equal(applyCorrectionOps(detached, [op], message), false, 'N4-rejected-before-mutation');
    assert.deepEqual(detached, original);
    const result = await applyMasterCorrection({ providers: [fakeProvider({ ops: [op] })], readFile: async () => null }, master, message, { dataClass: 'customer' });
    assert.deepEqual(result, { ok: false, error: 'ambiguous_target' }, 'N4-clarify-path');
  }
  const target: CorrectionOp[] = [{ op: 'replace', clauseId: 'c2', text: 'NewCo' }];
  assert(correctionTargetsBound(master, target, message), 'N4-full-current-text-control');
  assert(correctionTargetsBound(master, target, 'Change ABC to NewCo'), 'N4-unique-word-control');
  assert.equal(correctionTargetsBound(master, target, 'Change Construction to NewCo'), false, 'N4-shared-word-only');
  const single = structuredClone(master); single.clauses = single.clauses.filter(c => c.id !== 'c5');
  assert(correctionTargetsBound(single, target, 'Change company to NewCo'), 'N4-only-kind-control');
  assert.deepEqual(master, original);
}

function N7_code_continuations_stop_at_sentence_boundaries() {
  const description = 'Quote code ACC-24. Salary budget 15000 EGP.';
  const field = { kind: 'code' as const, label: 'Quote code ACC-24.', value: '15000' };
  const flags = new Set<JobBrief['flags'][number]>();
  assert.equal(codeValueBound(description, field.label, field.value), false, 'N7-trailing-period-bypass');
  assert.deepEqual(checkedInstructions({ subjectInstruction: null, requestedFields: [field] }, description, flags).requestedFields, []);
  assert(flags.has('field_not_verbatim'), 'N7-field-rejected');
  const master = validationMaster(), brief = { ...validationBrief(3), requestedFields: [field] };
  for (const name of ['code', 'ref'] as const) {
    const result = validateComposed({ composed: composed([{ kind: 'job', field: name, text: field.value }]),
      master, brief, selection: null, postText: description, answers: {}, years: null });
    assert.equal(result.ok, false, 'N7-final-validator-rejects-code');
    assert(result.violations.some(v => v.code === 'job_field_mismatch'));
  }
  for (const boundary of ['.', '!', '?', '؟', '؛', '\n', '\r\n']) {
    for (const label of ['Quote code ACC-24', `Quote code ACC-24${boundary}`])
      assert.equal(codeValueBound(`Quote code ACC-24${boundary} Salary budget 15000 EGP.`, label, '15000'), false, 'N7-no-sentence-crossing');
  }
  assert(codeValueBound(description, field.label, 'ACC-24'), 'N7-value-inside-label');
  assert(codeValueBound('Quote code: ACC-24.', 'Quote code:', 'ACC-24'), 'N7-same-sentence-continuation');
}

function F3_literal_reference_subjects_resolve_to_values() {
  const master = validationMaster(), name: Segment = { kind: 'clause', clauseId: master.sections.name!,
    text: master.clauses.find(c => c.id === master.sections.name)!.text };
  const brief = { ...validationBrief(3), title: 'Site Engineer', requestedFields: [{ kind: 'code' as const, label: 'Quote code ACC-24', value: 'ACC-24' }] };
  for (const [instruction, reference, expected] of [
    ['Subject: job title', 'job title', brief.title],
    ['Subject: position name', 'position name', brief.title],
    ['«العنوان: اسم الوظيفة»', 'اسم الوظيفة', brief.title],
    ['«الموضوع: المسمى الوظيفي»', 'المسمى الوظيفي', brief.title],
    ['Subject: reference number', 'reference number', 'ACC-24'],
    ['Subject: your name', 'your name', name.text],
  ]) {
    assert.equal(literalSubject(instruction), null, 'F3-reference-is-instruction');
    const current = { ...brief, subjectInstruction: instruction }, segments = subjectSegments(current, name);
    assert(segments); assert.equal(composed(segments).text, expected, 'F3-reference-resolved');
    assert(!segments.some(s => s.kind === 'job' && s.field === 'subject'), 'F3-no-literal-reference');
    const postText = `${instruction}\nSite Engineer\nQuote code ACC-24`;
    assert(validateComposed({ composed: composed(segments), master, brief: current, selection: null, postText, answers: {}, years: null }).ok, 'F3-resolved-provenance');
    const forged = validateComposed({ composed: composed([{ kind: 'job', field: 'subject', text: reference }]),
      master, brief: current, selection: null, postText, answers: {}, years: null });
    assert.equal(forged.ok, false, 'F3-literal-reference-validator-rejection');
  }
  assert.equal(subjectSegments({ ...brief, requestedFields: [], subjectInstruction: 'Subject: reference number' }, name), null, 'F3-missing-code-held');
  assert.equal(subjectSegments({ ...brief, subjectInstruction: 'Subject: your name' }, null), null, 'F3-missing-name-held');
  assert.equal(literalSubject('Use exactly [ACC-24] as the subject.'), '[ACC-24]', 'F3-real-literal-control');
  assert.equal(literalSubject('Subject: Job Title Specialist'), 'Job Title Specialist', 'F3-only-reference-phrase');
}

async function main() {
  N1_compact_rows_bind_companies_institutions_and_dates();
  N2_summary_never_authorizes_titles_or_degrees();
  N3_attached_qualifiers_survive_whole_field_matching();
  await N4_shared_words_do_not_bind_correction_targets();
  N7_code_continuations_stop_at_sentence_boundaries();
  F3_literal_reference_subjects_resolve_to_values();
  sanadLog.info('test', 'Passed round 2 regressions: N1, N2, N3, N4, N7 and F3');
}
main().catch(() => { sanadLog.error('test', 'Review round 2 unit suite failed'); process.exitCode = 1; });
