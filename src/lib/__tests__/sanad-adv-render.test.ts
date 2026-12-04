import './sanad-test-guard';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { checkCvPdf, matchPdfJsText, type PdfExpectation } from '../sanad/cv/pdf-gate';
import { checkPopplerPdf, type PopplerRunner } from '../sanad/cv/pdf-poppler';
import { selectionToCvV2, printedFields } from '../sanad/cv/selection-to-cv';
import { presetLabels } from '../sanad/cv/labels';
import { masterFromRaw, MASTER_PROMPT_VERSION } from '../sanad/cv/extract-master';
import { tailorFromMaster } from '../sanad/cv/tailor-code';
import { validationBrief } from './sanad-cv-validation-helpers';
import type { MasterRaw } from '../sanad/cv/wire';
import { smallPdf } from './sanad-cv-pdf-helpers';
import { sanadLog } from '../sanad/redact';
import { clauseNeedsTranslation, usableClause } from '../sanad/cv/clause-language';
import { makeClause } from '../sanad/cv/master';
import { approvedText } from '../sanad/cv/segments';
import { isLangNeutral } from '../sanad/cv/verbatim';

/** Adversarial contracts, not implementation snapshots:
 * - PLAN.md I-T3/I-T3b and DECISIONS.md #43: both engines, exact approved
 *   content/multiplicity, no missing/extra claims, readable unclipped ink.
 * - selection-to-cv.ts mapFields: every joined display field preserves provenance;
 *   tailor-code.ts: source experience order is immutable.
 * - pdf-poppler.ts: wrapped strings can continue across pages; no invented text.
 * - Existing pdf-gate/render-map tests: line wraps, mixed Arabic/Latin tokens,
 *   identifier spelling, complete fields, geometry, repeat counts and labels.
 * Each case below asserts the promised behavior and is intentionally RED on
 * the reviewed revision. Every PDF and extractor response is synthetic. No
 * Chromium, external process, provider, database, emulator or network is used.
 */
const cases: { name: string; run: () => void | Promise<void> }[] = [];
const test = (name: string, run: () => void | Promise<void>) => cases.push({ name, run });
const fakePoppler = (pages: string[]): PopplerRunner => async (_file, args) => ({
  stdout: args[0] === '-v' ? 'pdftotext version 26.09.0'
    : args[0] === '-enc' ? pages.map(p => `${p}\f`).join('') : `Pages: ${pages.length}\n`,
  stderr: '',
});
const expectation = (strings: string[], labels: string[] = [], maxPages = 1): PdfExpectation => ({ strings, labels, maxPages });
const textPages = (pages: string[][]) => pages.map(lines => lines.map(str => [{ str }]));
const diagnostics = (value: unknown) => JSON.stringify(value);

test('ADV-render-1: distinct approved tool names stay distinct — C++ replaced with C#', async () => {
  const expected = expectation(['C++']);
  const control = await checkCvPdf(smallPdf([[{ text: 'C++' }]]), expected, { poppler: fakePoppler(['C++']) });
  assert(control.ok, diagnostics(control));
  const altered = await checkCvPdf(smallPdf([[{ text: 'C#' }]]), expected, { poppler: fakePoppler(['C#']) });
  assert.equal(altered.ok, false, `Unapproved C# replaced approved C++; ${diagnostics(altered)}`);
});

test('ADV-render-2: approved text must be visible in the PDF — rendering mode 3 hides the entire CV', async () => {
  const expected = expectation(['Synthetic Engineer']);
  const control = await checkCvPdf(smallPdf([[{ text: 'Synthetic Engineer' }]]), expected,
    { poppler: fakePoppler(['Synthetic Engineer']) });
  assert(control.ok, diagnostics(control));
  // PDF text rendering mode 3 neither fills nor strokes glyphs. Both extractors
  // still expose their text, just as an accidentally invisible HTML text layer can.
  const invisible = smallPdf([[{ text: 'Synthetic Engineer', before: '3 Tr' }]]);
  assert(Buffer.from(invisible).includes(Buffer.from('3 Tr')), 'Fixture must really set invisible rendering mode');
  const result = await checkCvPdf(invisible, expected, { poppler: fakePoppler(['Synthetic Engineer']) });
  assert.equal(result.ok, false, `Invisible text was verified; ${diagnostics(result)}`);
});

test('ADV-render-3: mapping keeps each job title, employer, dates and bullets in its own ordered item', () => {
  const raw: MasterRaw = {
    isCv: true, name: 'Avery Synthetic', headline: null, summary: [],
    contact: { email: null, phone: null, location: null, links: [] },
    experiences: [
      { title: 'Senior Engineer', company: 'Imaginary Alpha', location: null, dates: '2022 - 2024', bullets: ['Led the synthetic team', 'Reviewed fictional systems'] },
      { title: 'Junior Engineer', company: 'Fictional Beta', location: null, dates: '2020 - 2022', bullets: ['Built imaginary tools'] },
    ],
    education: [], certifications: [], courses: [], activities: [], skills: [], languages: [], projects: [],
  };
  const source = ['Avery Synthetic', 'Senior Engineer', 'Imaginary Alpha', '2022 - 2024',
    'Led the synthetic team', 'Reviewed fictional systems',
    'Junior Engineer', 'Fictional Beta', '2020 - 2022', 'Built imaginary tools'].join('\n');
  const extracted = masterFromRaw(raw,
    { kinds: ['text'], textLayer: true, promptVersion: MASTER_PROMPT_VERSION }, source, true);
  assert(extracted.ok, 'Synthetic master must satisfy the real master validator');
  const master = extracted.master;
  const selection = { ...tailorFromMaster(master, validationBrief(), { years: 4 }), sections: master.sections, lang: 'en' as const };
  for (const lang of ['en', 'ar'] as const) {
    const { profile, document } = selectionToCvV2(master, selection.sections, lang);
    assert(document.profile);
    assert.deepEqual(document.profile.experiences, profile.experiences);
    const manifest = printedFields(master, selection.sections, lang);
    const byId = new Map(master.clauses.map(c => [c.id, c.text]));
    assert.deepEqual(profile.experiences.map(x => x.id), master.sections.experiences.map(x => x.id));
    master.sections.experiences.forEach((job, i) => {
      const mapped = profile.experiences[i];
      assert.equal(mapped.jobTitle[lang], byId.get(job.title!));
      assert.equal(mapped.company[lang], [job.company, job.location, job.dates].filter(Boolean).map(id => byId.get(id!)).join(' • '));
      assert.deepEqual(mapped.responsibilities.map(b => b[lang]), job.bullets.map(id => byId.get(id)));
      assert.deepEqual(manifest.filter(f => f.path.startsWith(`profile.experiences.${i}.`)).map(f => ({path: f.path, ids: f.clauseIds})), [
        {path: `profile.experiences.${i}.jobTitle.${lang}`, ids: [job.title]},
        {path: `profile.experiences.${i}.company.${lang}`, ids: [job.company, job.location, job.dates].filter(Boolean)},
        ...job.bullets.map((id, j) => ({path: `profile.experiences.${i}.responsibilities.${j}.${lang}`, ids: [id]})),
      ]);
    });
  }
});

test('ADV-render-4: correct mixed-script clauses survive line wrapping — Power BI followed by وSQL on the next line', async () => {
  const clause = 'محلل بيانات يستخدم Power BI وSQL.';
  const expected = expectation([clause]);
  const intact = matchPdfJsText(textPages([[clause]]), expected);
  assert.deepEqual(intact.missing, []); assert.deepEqual(intact.extra, []);
  const lines = ['محلل بيانات يستخدم Power BI', 'وSQL.'];
  const poppler = await checkPopplerPdf(new Uint8Array([1]), expected, { poppler: fakePoppler([lines.join('\n')]) });
  assert(poppler.ok, `Independent logical extraction must pass: ${diagnostics(poppler)}`);
  const wrapped = matchPdfJsText(textPages([lines]), expected);
  assert.deepEqual(wrapped.missing, [], `Every word is intact and in logical order; ${diagnostics(wrapped)}`);
});

test('ADV-render-5: Arabic clauses may continue across PDF pages — intact bullet crosses a page boundary', async () => {
  const clause = 'أعددت تقارير الإنتاج الشهرية';
  const expected = expectation([clause], [], 2);
  assert.deepEqual(matchPdfJsText(textPages([[clause]]), expected).missing, []);
  // Latin control proves that page-spanning matching is supported, rather than
  // asserting a new layout policy on the engine.
  assert.deepEqual(matchPdfJsText(textPages([['Prepared monthly'], ['production reports']]),
    expectation(['Prepared monthly production reports'], [], 2)).missing, []);
  const pages = [['أعددت تقارير'], ['الإنتاج الشهرية']];
  const poppler = await checkPopplerPdf(new Uint8Array([1]), expected,
    { poppler: fakePoppler(pages.map(lines => lines.join('\n'))) });
  assert(poppler.ok, diagnostics(poppler));
  const result = matchPdfJsText(textPages(pages), expected);
  assert.deepEqual(result.missing, [], `Correct Arabic bullet rejected only at page boundary; ${diagnostics(result)}`);
});

test('ADV-render-6: complete approved occurrences cannot steal from each other — SQL, Server administration, SQL Server', async () => {
  const expected = expectation(['SQL Server', 'Server administration', 'SQL']);
  const print = (lines: string[]) => smallPdf([lines.map((text, i) => ({ text, y: 50 + i * 25 }))]);
  const ordered = ['SQL Server', 'Server administration', 'SQL'];
  const control = await checkCvPdf(print(ordered), expected, { poppler: fakePoppler([ordered.join('\n')]) });
  assert(control.ok, diagnostics(control));
  // Every approved phrase has its own complete occurrence. A cross-line match
  // at the start must not consume the SQL / Server needed by those occurrences.
  const lines = ['SQL', 'Server administration', 'SQL Server'];
  const result = await checkCvPdf(print(lines), expected, { poppler: fakePoppler([lines.join('\n')]) });
  assert(result.engines.poppler.ok, diagnostics(result.engines.poppler));
  assert.equal(result.ok, true, `Greedy cross-line reservation lost an intact phrase; ${diagnostics(result)}`);
});

test('ADV-render-7: approved project names cannot be consumed as absent headings — project named Education', async () => {
  const pdf = smallPdf([[{ text: 'Projects', y: 25 }, { text: 'Education', y: 50 }]]);
  const poppler = fakePoppler(['Projects\nEducation']);
  const control = await checkCvPdf(pdf, expectation(['Education'], ['Projects']), { poppler });
  assert(control.ok, diagnostics(control));
  // This is the actual labels API used by preparation: includes headings for
  // sections absent from the CV as well as the project heading that is present.
  const result = await checkCvPdf(pdf, expectation(['Education'], presetLabels('en')), { poppler });
  assert(result.engines.pdfjs.ok, diagnostics(result.engines.pdfjs));
  assert.equal(result.ok, true, `Approved project title was removed as a nonexistent education heading; ${diagnostics(result)}`);
});

test('ADV-render-8: contact identifiers are language neutral — portfolio URL contains an Arabic path in an English CV', () => {
  const ascii = makeClause('c1', 'link', 'https://example.invalid/portfolio', 'customer_edit', () => true);
  const arabicPath = makeClause('c2', 'link', 'https://example.invalid/سيرة', 'customer_edit', () => true);
  assert(ascii && arabicPath, 'Both portfolio URLs must pass the production contact validator');
  assert.equal(clauseNeedsTranslation(ascii, 'en'), false);
  assert.equal(clauseNeedsTranslation(arabicPath, 'ar'), false);
  assert.equal(isLangNeutral(arabicPath), true, 'Identifiers carry no language vote by contract');
  assert.equal(approvedText(arabicPath.id, arabicPath.text), arabicPath.text, 'Printing must preserve the actual URL');
  // Observed: needsTranslation=true and usableClause=null. An English application
  // is put behind a translation requirement for an identifier that must not change.
  assert.equal(clauseNeedsTranslation(arabicPath, 'en'), false,
    `A valid URL requires translation; usableClause=${diagnostics(usableClause(arabicPath, 'en'))}`);
});

async function main() {
  const log = mock.method(sanadLog, 'warn', () => {});
  let failed = 0;
  try {
    for (const entry of cases) {
      try { await entry.run(); console.log(`PASS ${entry.name}`); }
      catch (error) {
        failed++;
        console.error(`FAIL ${entry.name}\n${error instanceof Error ? error.message : String(error)}`);
      }
    }
  } finally { log.mock.restore(); }
  console.log(`${failed}/${cases.length} adversarial assertions failed (expected on the reviewed revision)`);
  if (failed) process.exitCode = 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
