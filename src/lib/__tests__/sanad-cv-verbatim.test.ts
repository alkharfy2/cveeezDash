import './sanad-test-guard';
import assert from 'node:assert/strict';
import { extractMasterCv, masterFromRaw } from '../sanad/cv/extract-master';
import { normalizeVerbatim, verbatimChecker, verbatimMatcher, type VerbatimDiagnostics } from '../sanad/cv/verbatim';
import type { MasterRaw } from '../sanad/cv/wire';
import { prepareCvInput } from '../sanad/funnel/prepare-cv-input';
import { arabicTextLayerPdf } from './sanad-cv-visual-pdf-fixture';
import { textPart } from './sanad-cv-helpers';
import { fakeProvider } from '../sanad/llm/fake';

const source = { kinds: ['pdf' as const], textLayer: true, promptVersion: 'synthetic' };
const empty: MasterRaw = { isCv: true, name: 'Synthetic Person', headline: null, summary: [],
  contact: { email: null, phone: null, location: null, links: [] }, experiences: [], education: [],
  certifications: [], courses: [], activities: [], skills: [], languages: [], projects: [] };
const job = { title: 'Test Engineer', company: 'Imaginary Works', dates: '2019 - 2021', location: null,
  bullets: ['Reviewed drawings and documented results.'] };
const school = { degree: 'Bachelor of Testing', field: 'Synthetic Engineering', institution: 'Imaginary University',
  dates: '2015 - 2018', notes: ['Completed laboratory work.'] };
const gap = Array.from({ length: 9 }, (_, i) => `Additional detail ${i}`).join('\n');
function verified(raw: MasterRaw, text: string): boolean {
  const result = masterFromRaw(raw, source, text, true);
  assert(result.ok);
  return !result.master.reviewRequired;
}

// Before the fix these two probes failed, as did the distant/collapsed anchors below.
assert.equal(verbatimChecker('مدختسي', true, 'مدختسي')('يستخدم'), true, 'H1 reversed letters');
assert.equal(verbatimChecker('ريراقت مدختسي', true, 'ريراقت مدختسي')('يستخدم تقارير'), true, 'H1 visual line');
assert.equal(normalizeVerbatim('ﻣُـﺤَﺎﺳِﺐ'), normalizeVerbatim('محاسب'), 'H1 presentation forms/marks already folded');
assert.equal(verbatimChecker('Reviewed drawings and\ndocumented results.', true)(job.bullets[0]), true, 'H2 ordinary line wrap already works');
assert.equal(verified({ ...empty, experiences: [job] }, `Synthetic Person\n${job.title}\n${job.company}\n${gap}\n${job.dates}\n${job.bullets[0]}`), true, 'H2 long list with unique anchors');
assert.equal(verified({ ...empty, experiences: [job] }, `Synthetic Person\n${job.dates}\n${gap}\n${job.title}\n${job.company}\n${job.bullets[0]}`), true, 'H2 single detached column');
assert.equal(verified({ ...empty, experiences: [job] }, `Synthetic Person\n${job.title} | ${job.company} | ${job.dates}\n${job.bullets[0]}`), true, 'H2 delimited same row already works');
assert.equal(verified({ ...empty, experiences: [job] }, `Synthetic Person\n${job.title} ${job.company} ${job.dates}\n${job.bullets[0]}`), true, 'H2 collapsed column separators');
assert.equal(verified({ ...empty, education: [school] }, `Synthetic Person\n${school.degree}\n${school.field}\n${school.institution}\n${gap}\n${school.dates}\n${school.notes[0]}`), true, 'H3 long education');
assert.equal(verified({ ...empty, education: [school] }, `Synthetic Person\n${school.degree} ${school.field} ${school.institution} ${school.dates}\n${school.notes[0]}`), true, 'H3 collapsed columns');
assert(verified({ ...empty, experiences: [job] }, `Synthetic Person\nTest\nEngineer\n${job.company}\n${job.dates}\nReviewed drawings and\ndocumented results.`), 'H2 wrapped title and bullet');
assert(verified({ ...empty, education: [school] }, `Synthetic Person\nBachelor of\nTesting\n${school.field}\n${school.institution}\n${school.dates}\n${school.notes[0]}`), 'H3 wrapped degree');

const visual = 'ريراقت Excel / Google Sheets مدختسي';
assert.deepEqual(verbatimMatcher(visual, true, visual)('يستخدم Excel / Google Sheets تقارير'),
  { verbatim: true, reasons: ['only_visual_order'] });
const wrappedVisual = 'ريراقت مدختسي\nلامعا لجسي';
assert.deepEqual(verbatimMatcher(wrappedVisual, true, wrappedVisual)('يستخدم تقارير يسجل اعمال'),
  { verbatim: true, reasons: ['only_visual_order', 'line_wrap'] });
for (const [layer, text] of [['C++ مدختسي', 'يستخدم C++'], ['مدختسي Excel', 'Excel يستخدم'],
  ['ريراقت ٢٠٢٤ مدختسي', 'يستخدم ٢٠٢٤ تقارير'], ['ﺐِﺳﺎَﺤـُﻣ', 'محاسب']] as const)
  assert.equal(verbatimChecker(layer, true, layer)(text), true, 'H1 mixed runs and presentation forms');
assert.equal(verbatimChecker(visual, true)('يستخدم Excel / Google Sheets تقارير'), false, 'H1 PDF only');
assert.equal(verbatimChecker(visual, true, visual)('يستخدم C# تقارير'), false, 'H1 invented identifier');
assert.equal(verbatimChecker('ريراقت مدختسي', true, 'ريراقت مدختسي')('يستخدم قاري'), false, 'H1 whole tokens');
assert.equal(verbatimChecker('ريراقت مهم مدختسي', true, 'ريراقت مهم مدختسي')('يستخدم تقارير'), false, 'H1 no skipped tokens');
assert.equal(verbatimChecker('2019 - 2021', true, '2019 - 2021')('2021 - 2019'), false, 'H1 dates never reversed');
assert.equal(verbatimChecker('Google Sheets', true, 'Google Sheets')('Sheets Google'), false, 'H1 Latin never reversed');
assert.equal(verbatimChecker('', false)('Anything'), null);
const arabicRaw: MasterRaw = { ...empty, name: 'شخصية افتراضية', headline: 'محاسب تجريبي', summary: ['يستخدم تقارير'],
  experiences: [{ title: 'محاسب اختبار', company: 'شركة خيالية', dates: '2019 - 2021', location: null, bullets: ['يستخدم Excel'] }],
  education: [{ degree: 'بكالوريوس تجارة', field: 'محاسبة', institution: 'جامعة خيالية', dates: '2018', notes: [] }],
  skills: ['تقارير مالية'] };
const arabicLayer = ['ةيضارتفا ةيصخش', 'يبيرجت بساحم', 'ريراقت مدختسي', 'رابتخا بساحم', 'ةيلايخ ةكرش',
  '2019 - 2021', 'Excel مدختسي', 'ةراجت سويرولاكب', 'ةبساحم', 'ةيلايخ ةعماج', '2018', 'ةيلام ريراقت'].join('\n');
assert(verified(arabicRaw, arabicLayer), 'H1 all Arabic sections recover, including grouped jobs/education');
assert.equal(verified({ ...arabicRaw, experiences: [{ ...arabicRaw.experiences[0], bullets: ['يدير مفاعلات نووية'] }] }, arabicLayer), false, 'H1 invented Arabic bullet');
assert.deepEqual(verbatimMatcher('Reviewed drawings and\ndocumented results.', true)(job.bullets[0]),
  { verbatim: true, reasons: ['line_wrap'] });
assert.equal(verbatimChecker('Reviewed drawings and\nother work\ndocumented results.', true)(job.bullets[0]), false, 'H2 cannot skip wrapped text');
assert.equal(verbatimChecker('Assistant to Test Engineer Imaginary Works 2019 - 2021', true)(job.title, 'exp_title'), false, 'H2 no promoted title');
assert.equal(verbatimMatcher('Assistant to Test Engineer Imaginary Works 2019 - 2021', true)(job.title, 'exp_title',
  [job.company, job.dates]).verbatim, false, 'H2 sibling fields cannot authorize a promoted title');
for (const [original, value, kind, reason] of [
  ['Documented work.', 'Invented work.', 'exp_bullet', 'not_in_source'],
  ['C++', 'C#', 'skill', 'identifier_mismatch'],
  ['CMA in progress', 'CMA', 'cert_name', 'field_boundary'],
] as const) assert.deepEqual(verbatimMatcher(original, true)(value, kind), { verbatim: false, reasons: [reason] });

const otherJob = { ...job, title: 'Senior Tester', company: 'Other Works', dates: '2022 - 2024', bullets: [] };
const otherSchool = { ...school, degree: 'Master of Testing', institution: 'Other University', dates: '2020', notes: [] };
const rows = `Synthetic Person\n${job.title} | ${job.company} | ${job.dates}\n${job.bullets[0]}\n${otherJob.title} | ${otherJob.company} | ${otherJob.dates}`;
for (const field of ['company', 'dates'] as const) {
  const diagnostics: VerbatimDiagnostics = {};
  const result = masterFromRaw({ ...empty, experiences: [{ ...job, [field]: otherJob[field] }, otherJob] }, source, rows, true, rows, diagnostics);
  assert(result.ok);
  const ids = [result.master.sections.experiences.find(x => x.id === 'x1')!.title, ...result.master.sections.experiences.find(x => x.id === 'x1')!.bullets];
  assert(result.master.clauses.filter(c => ids.includes(c.id)).every(c => c.verbatim === false));
  assert(ids.every(id => diagnostics[id].includes('conflicting_row')), `negative ${field} from another job`);
}
assert.equal(verified({ ...empty, experiences: [{ ...job, bullets: ['Invented nuclear reactor management.'] }] }, rows), false, 'negative invented bullet');
const compact = rows.replace(/ \| /g, '\n');
assert.equal(verified({ ...empty, experiences: [{ ...job, company: otherJob.company }, { ...otherJob, company: job.company }] }, compact), false, 'negative compact multiline swap');
const sameTitleJob = { ...otherJob, title: job.title };
for (const separator of [' | ', '\n']) {
  const repeatedRows = `Synthetic Person\n${[job.title, job.company, job.dates].join(separator)}\n${job.bullets[0]}\n${[sameTitleJob.title, sameTitleJob.company, sameTitleJob.dates].join(separator)}`;
  assert(verified({ ...empty, experiences: [job, sameTitleJob] }, repeatedRows), 'H2 repeated title has distinct company/date rows');
  for (const field of ['company', 'dates'] as const)
    assert.equal(verified({ ...empty, experiences: [{ ...job, [field]: sameTitleJob[field] },
      { ...sameTitleJob, [field]: job[field] }] }, repeatedRows), false, `negative repeated-title ${field} swap`);
}
const schoolRows = `Synthetic Person\n${school.degree} | ${school.field} | ${school.institution} | ${school.dates}\n${otherSchool.degree} | ${otherSchool.field} | ${otherSchool.institution} | ${otherSchool.dates}`;
for (const field of ['institution', 'dates'] as const)
  assert.equal(verified({ ...empty, education: [{ ...school, [field]: otherSchool[field] }, otherSchool] }, schoolRows), false, `H3 wrong ${field}`);

// Duplicate anchors cannot authorize an extended span; an intervening job also blocks it.
const duplicateDates = `Synthetic Person\n${job.title}\n${job.company}\n${gap}\n${job.dates}\n${job.dates}\n${job.bullets[0]}`;
const diagnostics: VerbatimDiagnostics = {};
const ambiguous = masterFromRaw({ ...empty, experiences: [job] }, source, duplicateDates, true, duplicateDates, diagnostics);
assert(ambiguous.ok); assert(ambiguous.master.reviewRequired);
assert(diagnostics[ambiguous.master.sections.experiences.find(x => x.id === 'x1')!.title].includes('grouping_window'));
assert.equal(verified({ ...empty, experiences: [job, otherJob] },
  `Synthetic Person\n${job.title}\n${job.company}\n${gap}\n${otherJob.title}\n${otherJob.company}\n${otherJob.dates}\n${job.dates}\n${job.bullets[0]}`), false, 'H2 never extend across another job');
assert.equal(verified({ ...empty, experiences: [job, otherJob] },
  `Synthetic Person\n${job.dates}\n${otherJob.dates}\n${gap}\n${job.title}\n${job.company}\n${job.bullets[0]}\n${otherJob.title}\n${otherJob.company}`), false, 'H2 ambiguous multi-row detached column remains unverified');
const extendedDiagnostics: VerbatimDiagnostics = {};
const longSource = `Synthetic Person\n${job.title}\n${job.company}\n${gap}\n${job.dates}\n${job.bullets[0]}`;
const extended = masterFromRaw({ ...empty, experiences: [job] }, source, longSource, true, longSource, extendedDiagnostics);
assert(extended.ok); assert(!extended.master.reviewRequired);
assert(extendedDiagnostics[extended.master.sections.experiences.find(x => x.id === 'x1')!.title].includes('grouping_extended'));
assert(!JSON.stringify(extended.master).includes('grouping_extended'), 'diagnostics are not persisted');
console.log('✓ H1 visual Arabic; H2 unique extended anchors/collapsed columns/wrapping; H3 education; invented/mixed-job negatives');

async function extractorRegression() {
  const bytes = arabicTextLayerPdf();
  const deps = { readFile: async () => bytes };
  const part = textPart('', { kind: 'pdf', fileId: 'synthetic', pages: 1, mimeType: 'application/pdf' });
  const prepared = await prepareCvInput(deps, [part], { dataClass: 'customer', sourceText: true });
  assert(prepared.ok); assert(prepared.hasText);
  assert(prepared.pdfText.includes('مدختسي'), 'H1 actual intake extractor returns visual-order letters');
  const diagnostics: VerbatimDiagnostics = {};
  const result = await extractMasterCv({ ...deps, providers: [fakeProvider({ ...empty, name: 'شخصية افتراضية',
    headline: 'محاسب تجريبي', summary: ['يستخدم'] })] }, [part], { dataClass: 'customer', verbatimDiagnostics: diagnostics });
  assert(result.ok); assert(!result.master.reviewRequired, 'H1 name/headline/summary recover through real PDF intake');
  assert(result.master.clauses.every(c => diagnostics[c.id].includes('only_visual_order')));
  console.log('✓ actual prepareCvInput PDF text layer retains visual Arabic; new extraction verifies name/headline/summary');
}
extractorRegression().catch(error => { console.error(error); process.exitCode = 1; });
