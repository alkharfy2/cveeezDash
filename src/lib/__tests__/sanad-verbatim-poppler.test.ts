import './sanad-test-guard';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { extractMasterCv, masterFromRaw } from '../sanad/cv/extract-master';
import { extractPopplerText, popplerBin, type PopplerRunner } from '../sanad/cv/pdf-poppler';
import { verbatimMatcher, type VerbatimDiagnostics } from '../sanad/cv/verbatim';
import type { ClauseKind } from '../sanad/cv/types';
import type { MasterRaw } from '../sanad/cv/wire';
import { prepareCvInput } from '../sanad/funnel/prepare-cv-input';
import { fakeProvider } from '../sanad/llm/fake';
import { textPart } from './sanad-cv-helpers';

async function main() {
  const directory = join(process.cwd(), 'src/lib/__tests__/fixtures/sanad/verbatim');
  const [pdf, stdout, fixtureJson] = await Promise.all([
    fs.readFile(join(directory, 'synthetic-ar-chromium.pdf')),
    fs.readFile(join(directory, 'synthetic-ar-chromium.poppler-22.12.txt'), 'utf8'),
    fs.readFile(join(directory, 'synthetic-ar-chromium.clauses.json'), 'utf8'),
  ]);
  const fixture = JSON.parse(fixtureJson) as { clauses: [ClauseKind, string][] };
  assert.equal(fixture.clauses.length, 36);
  const value = (kind: ClauseKind, index = 0) => {
    const text = fixture.clauses.filter(([k]) => k === kind)[index]?.[1];
    assert(text, `fixture missing ${kind}[${index}]`);
    return text;
  };
  const raw: MasterRaw = { isCv: true, name: value('name'), headline: value('headline'), summary: [value('summary')],
    contact: { email: value('email'), phone: value('phone'), location: value('location'), links: [] },
    experiences: [0, 1].map(i => ({ title: value('exp_title', i), company: value('exp_company', i),
      dates: value('exp_dates', i), location: null,
      bullets: i === 0 ? [0, 1, 2].map(j => value('exp_bullet', j)) : [3, 4].map(j => value('exp_bullet', j)) })),
    education: [{ degree: value('edu_degree'), field: value('edu_field'), institution: value('edu_institution'),
      dates: value('edu_dates'), notes: [] }], certifications: [],
    courses: [{ name: value('course_name'), provider: value('course_provider'), date: value('course_date') }],
    activities: [{ name: value('activity_name'), organization: value('activity_organization'), date: value('activity_date') }],
    skills: fixture.clauses.filter(([k]) => k === 'skill').map(([, text]) => text),
    languages: [0, 1].map(i => ({ name: value('language_name', i), level: value('language_level', i) })), projects: [] };
  const source = { kinds: ['pdf' as const], textLayer: true, promptVersion: 'synthetic-poppler' };
  const part = textPart('', { kind: 'pdf', fileId: 'synthetic', pages: 1, mimeType: 'application/pdf' });
  const deps = { readFile: async () => Uint8Array.from(pdf) };
  const env = { SANAD_POPPLER_BIN: join(directory, 'fake-bin') };
  const paths: string[] = [];
  const runner: PopplerRunner = async (file, args, options) => {
    assert.equal(file, popplerBin('pdftotext', env));
    assert.deepEqual([args[0], args[1], args[3]], ['-enc', 'UTF-8', '-']);
    assert.equal(args.length, 4);
    assert.deepEqual(options, { encoding: 'utf8', timeout: 15_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    assert.deepEqual(await fs.readFile(args[2]), pdf, 'private file contains the original input');
    paths.push(args[2]);
    return { stdout, stderr: '' };
  };
  const pdfSourceText = (bytes: Uint8Array) => extractPopplerText(bytes, { env, poppler: runner });
  // The actual fixture goes through pdf.js in process. Only Poppler is recorded;
  // the test guard prohibits spawning a binary or contacting any real provider.
  const baseline = await prepareCvInput(deps, [part], { dataClass: 'customer', sourceText: true });
  const prepared = await prepareCvInput({ ...deps, pdfSourceText }, [part], { dataClass: 'customer', sourceText: true });
  assert(baseline.ok); assert(prepared.ok);
  assert.equal(baseline.popplerText, '');
  assert.equal(prepared.popplerText, stdout);
  assert.equal(prepared.sourceText, `${baseline.sourceText}\n${stdout}`);
  assert.equal(prepared.pdfText, `${baseline.pdfText}\n${stdout}`);
  assert.deepEqual(prepared.documents, baseline.documents);
  assert.deepEqual(prepared.texts, baseline.texts);
  const mixed = await prepareCvInput({ ...deps, pdfSourceText }, [part, textPart('Customer followup')],
    { dataClass: 'customer', sourceText: true });
  assert(mixed.ok);
  assert.equal(mixed.sourceText, `${baseline.sourceText}\nCustomer followup\n${stdout}`);
  assert.equal(verbatimMatcher(mixed.sourceText, true, mixed.pdfText, mixed.popplerText)
    ('Customer followup يوسف كمال عبد الرحيم', 'summary').verbatim, false, 'a clause cannot cross engine boundaries');
  const check = verbatimMatcher(prepared.sourceText, prepared.hasText, prepared.pdfText, prepared.popplerText);
  for (const [kind, text] of fixture.clauses) {
    if (kind === 'edu_degree' || kind === 'edu_field') continue;
    const companions = kind === 'activity_name' ? [value('activity_organization'), value('activity_date')] : [];
    assert.equal(check(text, kind, companions).verbatim, true, `${kind}: ${text}`);
  }
  assert.equal(check(value('edu_degree'), 'edu_degree').verbatim, false, 'degree needs its known sibling fields');
  const diagnostics: VerbatimDiagnostics = {};
  const master = masterFromRaw(raw, source, prepared.sourceText, prepared.hasText, prepared.pdfText, diagnostics, prepared.popplerText);
  assert(master.ok);
  assert.equal(master.master.clauses.length, fixture.clauses.length);
  assert(master.master.clauses.every(c => c.verbatim === true), JSON.stringify(diagnostics));
  assert(!master.master.reviewReasons.includes('not_verbatim'));
  assert.equal(master.master.reviewRequired, false);
  const degree = master.master.clauses.find(c => c.kind === 'edu_degree')!;
  assert(diagnostics[degree.id].includes('adjacent_fields'), 'education uses existing sibling verification');
  const extracted = await extractMasterCv({ ...deps, pdfSourceText, providers: [fakeProvider(raw)] }, [part], { dataClass: 'customer' });
  assert(extracted.ok);
  assert(extracted.master.clauses.every(c => c.verbatim === true), 'full extraction wires the second source through grouping');
  assert(!extracted.master.reviewReasons.includes('not_verbatim'));

  const negatives: [ClauseKind, string][] = [
    ['exp_dates', '01/2022 — حتى الآن'],
    ['summary', value('summary').replace('5 سنين', '6 سنين')],
    ['exp_title', 'محاسب عام أول'],
    ['exp_bullet', value('exp_bullet').replace('اليومية', 'الميزانيات')], // real word, different source line
    ['summary', value('summary').replace('Excel وSAP', 'Excel وOracle')],
    ['summary', value('summary').replace('Excel وSAP', 'SAP وExcel')],
    ['exp_bullet', value('exp_bullet', 1).replace('Excel وPower BI', 'Power BI وExcel')],
    ['exp_bullet', value('exp_bullet', 1).replace('Excel وPower BI', 'Excel وOracle')],
    ['skill', 'إعداد الميزان'], // cannot match part of الميزانيات
    ['summary', `${value('exp_bullet')} ${value('exp_bullet', 1)}`], // adjacent complete sentences are not a wrap
    ['summary', `${value('exp_bullet')} ${value('exp_bullet', 4)}`], // cannot skip intervening lines
    ['course_name', 'دورة Excel متقدم أول'],
  ];
  for (const [kind, text] of negatives) assert.equal(check(text, kind).verbatim, false, `invented ${kind}: ${text}`);
  // NOT a negative: the recorded RTL PDF reading literally contains 2020 —
  // 2019. Both that run order and the logical RTL 2019 — 2020 prove provenance.
  // A provenance check cannot decide whether those dates are chronologically
  // sensible. Ordinary LTR ranges have no authorization to reverse, below.
  assert(stdout.includes('2020 — 2019'));
  assert.equal(check('2020 — 2019', 'exp_dates').verbatim, true);
  assert.equal(check('2019 — 2020', 'exp_dates').verbatim, true);
  assert.equal(check('2020 — 2018', 'exp_dates').verbatim, false);
  assert.equal(verbatimMatcher('', true, '', '2019 — 2020')('2020 — 2019', 'exp_dates').verbatim, false);
  const glued = verbatimMatcher('', true, '', '\u202bخدمة و\u202a 11\u202c شهرا\u202c');
  assert.equal(glued('و11', 'skill').verbatim, true);
  assert.equal(glued('11', 'skill').verbatim, false, 'bidi padding cannot split a glued numeric anchor');
  const tools = verbatimMatcher('', true, '', '\u202bيستخدم \u202aC++\u202c\u202c');
  assert.equal(tools('C++', 'skill').verbatim, true);
  assert.equal(tools('C#', 'skill').verbatim, false, 'the readable view preserves protected tool punctuation');
  assert.equal(verbatimMatcher('', true, '', '\u202bاسم أول ، اسم ثاني\u202c')('اسم ثاني اسم أول', 'summary').verbatim,
    false, 'neutral punctuation cannot split one Arabic run into reorderable fields');

  // Whole-record verification must still reject borrowing another job's date.
  const swapped = masterFromRaw({ ...raw, experiences: raw.experiences.map((x, i) => ({ ...x,
    dates: raw.experiences[1 - i].dates })) }, source, prepared.sourceText, true, prepared.pdfText, {}, prepared.popplerText);
  assert(swapped.ok);
  assert(swapped.master.clauses.filter(c => c.kind === 'exp_title' || c.kind === 'exp_dates').every(c => c.verbatim === false));
  // Two language records share one physical line («العربية: اللغة الأم · الإنجليزية: جيد»). The segment rule
  // separates them, so swapping their levels across the «·» must still fail.
  const swappedLevels = masterFromRaw({ ...raw, languages: raw.languages.map((x, i) => ({ ...x,
    level: raw.languages[1 - i].level })) }, source, prepared.sourceText, true, prepared.pdfText, {}, prepared.popplerText);
  assert(swappedLevels.ok);
  assert(swappedLevels.master.clauses.filter(c => c.kind === 'language_level').every(c => c.verbatim === false),
    'a level cannot be borrowed from the neighbouring record on the same line');

  const failing: PopplerRunner = async (_file, args) => { paths.push(args[2]); throw new Error('missing, timeout or engine error'); };
  const failed = await prepareCvInput({ ...deps,
    pdfSourceText: (bytes: Uint8Array) => extractPopplerText(bytes, { poppler: failing }) }, [part], { dataClass: 'customer', sourceText: true });
  assert.deepEqual(failed, baseline, 'a failed optional engine preserves pdf.js-only intake exactly');
  assert(failed.ok);
  const previous = masterFromRaw(raw, source, baseline.sourceText, baseline.hasText, baseline.pdfText);
  const fallback = masterFromRaw(raw, source, failed.sourceText, failed.hasText, failed.pdfText, {}, failed.popplerText);
  assert.deepEqual(fallback, previous, 'failed Poppler preserves every existing clause result and the master hash');
  assert(previous.ok); assert(previous.master.reviewReasons.includes('not_verbatim'), 'fixture reproduces pdf.js-alone failure');
  const thrownDep = await prepareCvInput({ ...deps, pdfSourceText: async () => { throw new Error('optional dependency'); } },
    [part], { dataClass: 'customer', sourceText: true });
  assert.deepEqual(thrownDep, baseline);
  for (const text of ['', '\0', 'a'.repeat(4 * 1024 * 1024 + 1)]) {
    assert.equal(await extractPopplerText(pdf, { poppler: async (_file, args) => {
      paths.push(args[2]); return { stdout: text, stderr: '' };
    } }), null, 'empty, invalid and oversized stdout fail soft');
  }
  assert(paths.length >= 6);
  for (const path of paths) await assert.rejects(fs.stat(dirname(path)), { code: 'ENOENT' }, 'temp directory is deleted on success and failure');
  let profileCalls = 0;
  await prepareCvInput({ ...deps, pdfSourceText: async () => { profileCalls++; return stdout; } }, [part], { dataClass: 'customer' });
  assert.equal(profileCalls, 0, 'profile extraction does not request provenance text');
  console.log('✓ synthetic Chromium Arabic: all 36 clauses, grouping, exact negatives, Poppler seam/cleanup and pdf.js fallback');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
