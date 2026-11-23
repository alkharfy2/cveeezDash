import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { validationMaster, validationBrief } from './sanad-cv-validation-helpers';
import { JOB_POST_FIXTURES } from '../sanad/cv/fixtures-posts';
import { tailorFromMaster } from '../sanad/cv/tailor-code';
import { finishMaster } from '../sanad/cv/master';
import { TEMPLATE_REGISTRY, formatAnswer, formatYears, type Segment } from '../sanad/cv/segments';
import { validateComposed, NEUTRAL_WORDS, scanClaimTokens, type ValidateComposedInput, type ViolationCode } from '../sanad/cv/validate';

const master = validationMaster(1), brief = validationBrief();
const base: Omit<ValidateComposedInput, 'composed'> = { master, brief, selection: null, postText: JOB_POST_FIXTURES[0].description,
  answers: { notice_period: '30 days', expected_salary: '15000 EGP', current_salary: '12000 EGP' }, years: 5 };
function input(segments: Segment[], patch: Partial<ValidateComposedInput> = {}): ValidateComposedInput {
  return { ...base, composed: { segments, text: segments.map(s => s.text).join('') }, ...patch };
}
const cite = master.sections.experiences[0].bullets[0];
const model = (text: string, cites = [cite]): Segment => ({ kind: 'model', text, cites });
let planted = 0, misses = 0, clean = 0;
function refused(name: string, segments: Segment[], code: ViolationCode, patch: Partial<ValidateComposedInput> = {}) {
  planted++;
  const r = validateComposed(input(segments, patch));
  if (r.ok || !r.violations.some(v => v.code === code)) { misses++; console.error(`MISS ${name}: expected ${code}`); }
  assert.equal(r.validatorVersion, 'val-v1');
}
function passed(name: string, segments: Segment[], patch: Partial<ValidateComposedInput> = {}) {
  const i = input(segments, patch), r = validateComposed(i); clean++;
  assert(r.ok, `clean case ${name}: ${r.violations.map(v => v.code).join(',')}`);
  assert.equal(r.outputHash, createHash('sha256').update(i.composed.text).digest('hex'));
}

// Each of these is a separate planted composition, not an assertion on a token helper.
for (const text of [
  'Worked at Google', 'Worked at Siemens', 'Worked at Acme Corporation', 'Studied at Harvard University',
  'Studied at Oxford', 'Graduated from Cairo University', 'Started in 2030', 'Completed in 2099',
  'Experience 7 years', 'Experience ٧ سنوات', 'Experience ۷ years', 'Experience 1950',
  'Skilled with SAP', 'Skilled with Odoo', 'Skilled with AutoCAD', 'Skilled with Revit', 'Skilled with Oracle',
  'Certified CMA', 'Certified PMP', 'Certified CPA', 'Certified ACCA', 'Senior Engineer', 'Lead Engineer',
  'Head of Engineering', 'Chief Engineer', 'Principal Engineer', 'Engineering Manager', 'Director', 'Supervisor',
  'Team leader', 'مهندس أول', 'مدير', 'رئيس', 'كبير', 'مشرف', 'قائد', 'مسؤول',
  'MBA', 'ماجستير', 'PhD', 'MSc', 'B.Sc', 'ليسانس', 'دكتوراه', 'دبلوم',
  'changed@example.org', '+20 111 222 3333', 'https://invented.example.org/path', 'invented.example.org',
  'Cut costs by 30%', 'Saved USD 5000', 'Delivered 12-15 projects', 'Improved by ٣٠٪',
]) refused(`invented-${planted}`, [model(text)], 'uncovered_claim');

const first = master.clauses[0];
refused('clause-one-word', [{ kind: 'clause', clauseId: first.id, text: `${first.text} Invented` }], 'clause_altered');
refused('unknown-clause', [{ kind: 'clause', clauseId: 'c9999', text: first.text }], 'unknown_clause');
refused('template-unknown', [{ kind: 'template', templateId: 'not-registered', text: 'Hello' }], 'unknown_template');
refused('template-prototype', [{ kind: 'template', templateId: 'toString', text: 'Hello' }], 'unknown_template');
refused('template-altered', [{ kind: 'template', templateId: 'greeting.en', text: 'Hello, SAP' }], 'template_altered');
refused('job-not-in-post', [{ kind: 'job', field: 'employer', text: brief.employerName! }], 'job_field_mismatch', { postText: 'A vacancy' });
refused('job-not-in-brief', [{ kind: 'job', field: 'title', text: 'Invented Engineer' }], 'job_field_mismatch');
refused('job-substring', [{ kind: 'job', field: 'title', text: brief.title }], 'job_field_mismatch', { postText: `${brief.title}s` });
refused('answer-changed', [{ kind: 'answer', key: 'expected_salary', text: '17000 EGP' }], 'answer_mismatch');
refused('answer-missing', [{ kind: 'answer', key: 'notice_period', text: '30 days' }], 'answer_mismatch', { answers: {} });
refused('derived-changed', [{ kind: 'derived', key: 'years', text: '7' }], 'derived_mismatch');
refused('derived-null', [{ kind: 'derived', key: 'years', text: '5' }], 'derived_mismatch', { years: null });
refused('no-cites', [model('Worked with pumps', [])], 'model_uncited');
refused('unknown-cite', [model('Worked with pumps', ['c9999'])], 'model_cite_unknown');
refused('arabic-new-content', [model('ابتكرت')], 'model_new_content');
refused('zero-width', [model('S\u200bAP')], 'invisible_chars');
refused('zero-width-scan', [model('S\u200bAP')], 'uncovered_claim');
refused('homoglyph', [model('\u0410utoCAD')], 'foreign_script');
refused('greek', [model('ΑutoCAD')], 'foreign_script');
refused('bidi', [model('SAP\u202e')], 'invisible_chars');
refused('bidi-isolate', [model('\u2066SAP\u2069')], 'invisible_chars');
refused('concat', [{ kind: 'clause', clauseId: first.id, text: first.text }], 'concat_mismatch', {
  composed: { segments: [{ kind: 'clause', clauseId: first.id, text: first.text }], text: `${first.text} SAP` } });
refused('translation-not-approved', [{ kind: 'clause', clauseId: first.id, text: 'اسم مترجم' }], 'clause_altered');
refused('wrong-source-translation', [{ kind: 'clause', clauseId: first.id, text: 'اسم مترجم' }], 'clause_altered', {
  approvedTranslations: { t1: { sourceClauseId: cite, text: 'اسم مترجم' } } });

const selection = tailorFromMaster(master, brief, { years: 5 }); selection.sections.summary = [];
const summary = master.clauses.find(c => c.id === master.sections.summary[0])!;
refused('unselected-clause', [{ kind: 'clause', clauseId: summary.id, text: summary.text }], 'clause_not_selected', { selection });
refused('unselected-cite', [model(summary.text, [summary.id])], 'model_cite_unknown', { selection });
refused('stale', [], 'stale_master', { selection: { ...selection, masterHash: 'stale' } });
refused('exception', [], 'validator_error', { master: null as unknown as typeof master });
refused('malformed-segment', [{ kind: 'alien', text: 'hello' } as unknown as Segment], 'validator_error');
// Same claim elsewhere cannot launder an unsupported model segment or a boundary-spanning name.
const school = master.clauses.find(c => c.kind === 'edu_institution')!;
refused('cross-segment-laundering', [{ kind: 'clause', clauseId: school.id, text: school.text },
  { kind: 'template', templateId: 'join.line', text: '\n' }, model(school.text)], 'uncovered_claim');
const engineered = structuredClone(master);
engineered.clauses.find(c => c.id === engineered.sections.name)!.text = 'S';
engineered.clauses.find(c => c.id === engineered.sections.headline)!.text = 'AP'; finishMaster(engineered);
refused('split-skill', [{ kind: 'clause', clauseId: engineered.sections.name!, text: 'S' },
  { kind: 'clause', clauseId: engineered.sections.headline!, text: 'AP' }], 'uncovered_claim', { master: engineered });

for (const [original, altered, lang] of [['5 years of experience', '7 years of experience', 'en'],
  ['خبرة ٥ سنوات', 'خبرة ٧ سنوات', 'ar'], ['خبرة ۵ سنوات', 'خبرة ۷ سنوات', 'ar']] as const) {
  const m = structuredClone(master), id = m.sections.summary[0], c = m.clauses.find(c => c.id === id)!;
  c.text = original; c.lang = lang; finishMaster(m);
  refused(`changed-number-${lang}-${planted}`, [{ kind: 'clause', clauseId: id, text: altered }], 'clause_altered', { master: m });
  refused(`changed-model-number-${lang}-${planted}`, [model(altered, [id])], 'uncovered_claim', { master: m });
  passed(`confirmed-digits-${lang}-${clean}`, [{ kind: 'clause', clauseId: id, text: original }], { master: m });
}
const arabicStem = structuredClone(master), stemId = arabicStem.sections.summary[0];
const stemClause = arabicStem.clauses.find(c => c.id === stemId)!; stemClause.text = 'محاسب'; stemClause.lang = 'ar'; finishMaster(arabicStem);
passed('arabic-stacked-prefixes', [model('وبالمحاسبين', [stemId])], { master: arabicStem });

for (let i = 0; i < 5; i++) {
  const m = validationMaster(i);
  for (const kind of ['name', 'summary', 'email', 'phone', 'edu_dates', 'skill', 'exp_bullet'] as const) {
    const c = m.clauses.find(c => c.kind === kind)!;
    passed(`fixture-${i}-${kind}`, [{ kind: 'clause', clauseId: c.id, text: c.text }], { master: m });
  }
  const c = m.clauses.find(c => c.kind === 'exp_bullet')!;
  passed(`reorder-${i}`, [model(c.text.split(' ').reverse().join(' '), [c.id])], { master: m });
}
for (const [templateId, t] of Object.entries(TEMPLATE_REGISTRY)) {
  // Templates may use ordinary vocabulary; factual claim classes stay forbidden.
  assert.equal(scanClaimTokens(t.text).filter(c => c.kind !== 'latin').length, 0, `template contains claims: ${templateId}`);
  passed(templateId, [{ kind: 'template', templateId, text: t.text }]);
}
assert.equal(scanClaimTokens('position attached وظيفة').filter(c => c.kind !== 'latin').length, 0);
for (const text of ['2030', 'test@example.org', '+20 111 222 3333', 'https://example.org', 'SAP', 'PMP', 'MBA', 'Senior', 'مدير'])
  assert(scanClaimTokens(text).some(c => c.kind !== 'latin'), `template invariant must reject ${text}`);
for (const word of NEUTRAL_WORDS) assert.equal(scanClaimTokens(word).length, 0, 'neutral vocabulary overlaps a claim class');
for (const field of ['title', 'employer', 'subject', 'code', 'ref'] as const) {
  const value = field === 'title' ? brief.title : field === 'employer' ? brief.employerName! : field === 'subject' ? brief.subjectInstruction! : 'SE-12';
  passed(`job-${field}`, [{ kind: 'job', field, text: value }]);
}
for (const key of ['notice_period', 'expected_salary', 'current_salary'] as const)
  passed(`answer-${key}`, [{ kind: 'answer', key, text: formatAnswer(key, base.answers[key]) }]);
passed('years', [{ kind: 'derived', key: 'years', text: formatYears(5) }]);
passed('approved-translation', [{ kind: 'clause', clauseId: first.id, text: 'اسم مترجم' }], {
  approvedTranslations: { t1: { sourceClauseId: first.id, text: 'اسم مترجم' } } });
passed('approved-translation-id', [{ kind: 'clause', clauseId: 't1', text: 'اسم مترجم' }], {
  approvedTranslations: { t1: { sourceClauseId: first.id, text: 'اسم مترجم' } } });
const bullet = master.clauses.find(c => c.id === cite)!;
passed('neutral-model', [model(`Worked with ${bullet.text}`)]);
// Stemmed rewording retains content; units/identifiers never stem.
passed('light-stem', [model('Schedule preventive maintenance for production pump')]);
console.log(`Claim validator: planted=${planted}; misses=${misses}; clean=${clean}`);
assert(planted >= 60); assert(clean >= 20); assert.equal(misses, 0, 'planted cases missed');
