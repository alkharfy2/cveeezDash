import './sanad-test-guard';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { allowGuardedChildProcess } from './sanad-test-guard';
import { validationMaster, validationBrief } from './sanad-cv-validation-helpers';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { masterToCvV2, renderMasterPdf, renderTailoredPdf, maxPagesFor, MASTER_REVIEW_MAX_PAGES } from '../sanad/cv/render-master';
import { tailorFromMaster } from '../sanad/cv/tailor-code';
import { checkCvPdf } from '../sanad/cv/pdf-gate';
import { popplerBin, type PopplerRunner } from '../sanad/cv/pdf-poppler';
import { normalizeDigits } from '../funnel/arabic';
import { stripHarakat } from '../sanad/cv/render-pdf';
import { expectedPrintedStrings, presetLabels, validateTailoredCv } from '../sanad/cv/validate-cv';
import { arabicRenderRegressionMaster, longArabicParagraphMaster } from './sanad-cv-pdf-gate-render-fixtures';
import type { FuzzCapture } from './sanad-cv-pdf-replay-helpers';
import { captureExpectation } from './sanad-cv-pdf-replay-helpers';
import { masterHash } from '../sanad/cv/master';

/** Check the real extractor's whole words, with multiplicities. Never join
 * whitespace or apply the gate's punctuation-insensitive content inventory:
 * that would hide kerning splits. Only fold Unicode forms/controls and the
 * harakat stripped by the production renderer and Arabic digit forms, retaining word spelling and case.
 */
function assertIntactWords(expected: string[], output: string, context: string): number {
  const words = (text: string) => normalizeDigits(stripHarakat(text.normalize('NFKC')))
    // pdftotext wraps each bidi run in embedding controls, and a run boundary is a word boundary: an Arabic month
    // and the next range's year come out as \u00ab2020\u202c\u064a\u0646\u0627\u064a\u0631\u00bb (measured on the cost fixture, 2026-12-03).
    .replace(/[\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/gu, ' ')
    // Script and letter↔digit boundaries are bidi run boundaries too («وSQL», «و١١»); splits INSIDE a run stay errors.
    .replace(/(?<=\p{Script=Arabic})(?=\p{Script=Latin})|(?<=\p{Script=Latin})(?=\p{Script=Arabic})|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/gu, ' ')
    .match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  const actual = new Map<string, number>();
  for (const word of words(output)) actual.set(word, (actual.get(word) ?? 0) + 1);
  const required = expected.flatMap(words);
  for (const word of required) {
    const remaining = actual.get(word) ?? 0;
    assert(remaining > 0, `${context}: pdftotext missing intact word ${JSON.stringify(word)}`);
    actual.set(word, remaining - 1);
  }
  return required.length;
}

async function main() {
  if (process.env.SANAD_RENDER_TESTS !== '1') { console.log('skipped: set SANAD_RENDER_TESTS=1 for Chromium PDF gate renders'); return; }
  allowGuardedChildProcess();
  // Explicit callback wrapper: the L0 guard wraps execFile, so Node's custom
  // promisify hook (which returns both stdout and stderr) is not preserved.
  const run: PopplerRunner = (file, args, options) => new Promise((resolve, reject) => {
    execFile(file, args, options, (error, stdout, stderr) => error ? reject(error) : resolve({ stdout, stderr }));
  });
  // Missing/broken binaries are fatal in opted-in runs, including local runs.
  for (const name of ['pdftotext', 'pdfinfo'] as const) {
    const { stdout, stderr } = await run(popplerBin(name), ['-v'],
      { encoding: 'utf8', timeout: 15_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    console.log(`${name}: ${(stdout + stderr).trim()}`);
  }
  let popplerText = '';
  // Observe the SAME real pdftotext invocation used by the gate, with no mocks.
  const poppler: PopplerRunner = async (file, args, options) => {
    const result = await run(file, args, options);
    if (args[0] === '-enc') popplerText = result.stdout;
    return result;
  };
  globalThis.fetch = async () => { throw new Error('Network disabled for fixture renders'); };
  // Browser requests bypass Node's L0 guard: disable background networking and abort all
  // HTTP requests before navigation. Fonts are already embedded by buildCvHtml.
  const launch = puppeteer.launch.bind(puppeteer);
  let loggedBrowser = false;
  puppeteer.launch = async options => {
    const browser = await launch({ ...options, args: [...(options?.args ?? []), '--disable-background-networking',
      '--disable-component-update', '--disable-sync', '--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND'] });
    if (!loggedBrowser) { console.log(`Chromium: ${await browser.version()}`); loggedBrowser = true; }
    const newPage = browser.newPage.bind(browser);
    browser.newPage = async () => {
      const page = await newPage(); await page.setRequestInterception(true);
      page.on('request', request => { if (/^(data:|about:|blob:)/.test(request.url())) void request.continue(); else void request.abort(); });
      return page;
    };
    return browser;
  };
  const nowMs = Date.parse('2026-11-23T12:00:00Z');
  let min = Infinity, renders = 0;
  const failed: string[] = [], disagreements: string[] = [];
  const fixtures = [
    ...MASTER_CV_FIXTURES.map((f, i) => ({ ...f, master: validationMaster(i), brief: validationBrief(i === 3 ? 2 : i === 4 ? 4 : i === 1 ? 3 : 0) })),
    { id: 'arabic-render-regressions', years: 8, master: arabicRenderRegressionMaster(), brief: validationBrief(1) },
    { id: 'long-arabic-paragraphs', years: 8, master: longArabicParagraphMaster(), brief: validationBrief(1) },
  ];
  try {
    for (const f of fixtures) {
      const { master, brief } = f;
      const tailored = tailorFromMaster(master, brief, { years: f.years });
      const lang: 'ar' | 'en' = master.lang === 'ar' ? 'ar' : 'en';
      const full = { ...tailored, sections: master.sections, lang };
      // Validate exactly the mapper that is passed to the production renderer.
      assert(masterToCvV2(master, { lang, years: f.years }));
      for (const [kind, selection] of [['master', full], ['tailored', tailored]] as const) {
        assert(validateTailoredCv({ master, selection, lang: selection.lang }).ok, `mapping ${f.id}/${kind}`);
        const rendered = kind === 'master' ? await renderMasterPdf(master, { lang, years: f.years, nowMs })
          : await renderTailoredPdf(master, selection, { years: f.years, nowMs });
        const strings = expectedPrintedStrings(master, selection, selection.lang);
        popplerText = '';
        const result = await checkCvPdf(rendered.pdf, { strings,
          labels: presetLabels(selection.lang), maxPages: kind === 'master' ? MASTER_REVIEW_MAX_PAGES : maxPagesFor(f.years, master, nowMs) }, { poppler });
        console.log(`render ${f.id}/${kind}: pages=${result.pages}; minFontPt=${result.minFontPt}; warnings=${result.warnings.join(',') || 'none'}; problems=${result.problems.join(',') || 'none'}; disagreement=${result.disagreement}`);
        assert(!result.engines.poppler.problems.includes('split_words'), `${f.id}/${kind}: split_words`);
        assert(popplerText.length > 0, `${f.id}/${kind}: pdftotext must extract text`);
        const intactWords = assertIntactWords(strings, popplerText, `${f.id}/${kind}`);
        console.log(`text layer ${f.id}/${kind}: ${intactWords} intact words; split_words=none`);
        if (result.disagreement) disagreements.push(`${f.id}/${kind}`);
        if (!result.ok) failed.push(`${f.id}/${kind}`);
        min = Math.min(min, result.minFontPt ?? Infinity); renders++;
      }
    }
    // Re-render the structural twins through the corrected Sanad shell. The old
    // twin-12 PDF must keep failing replay; fresh ink must fit every page clip.
    for (const index of [12,18]) {
      const capture:FuzzCapture=JSON.parse(await readFile(join(process.cwd(),
        `src/lib/__tests__/fixtures/sanad/pdf-gate/fuzz/twin-${index}.json`),'utf8'));
      const variants=[capture.master];
      if (index === 12) {
        const tall=structuredClone(capture.master);
        for (const clause of tall.clauses) if (clause.kind === 'exp_title') clause.text += ' أإآ';
        tall.hash=masterHash(tall); variants.push(tall);
      }
      for (const [variant,master] of variants.entries()) {
        const lang:'ar' | 'en'=master.lang === 'ar' ? 'ar' : 'en';
        const selection={...capture.selection,masterHash:master.hash,sections:master.sections,lang};
        const rendered=await renderMasterPdf(master,{lang,years:null,nowMs});
        const expectation=captureExpectation(master,selection,'master',nowMs);
        const result=await checkCvPdf(rendered.pdf,expectation,{poppler});
        assert(result.ok, `fresh twin-${index}/${variant}: ${JSON.stringify(result)}`);
        assertIntactWords(expectation.strings,popplerText,`fresh twin-${index}/${variant}`);
        min=Math.min(min,result.minFontPt ?? Infinity); renders++;
        console.log(`fresh twin-${index}/${variant}: no extra or clipped ink`);
      }
    }
  } finally { puppeteer.launch = launch; }
  console.log(`Chromium PDF gate: ${renders - failed.length}/${renders} renders passed; measured minimum=${min.toFixed(3)} pt`);
  assert.equal(disagreements.length, 0, `Engine disagreements: ${disagreements.join(', ')}`);
  assert.equal(failed.length, 0, `PDF gate failures: ${failed.join(', ')}`);
}
main().catch(error => { console.error(error instanceof Error ? error.message : 'Render test failed'); process.exitCode = 1; });
