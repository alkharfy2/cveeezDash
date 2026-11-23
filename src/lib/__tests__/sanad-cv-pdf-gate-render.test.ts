import './sanad-test-guard';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import { allowGuardedChildProcess } from './sanad-test-guard';
import { validationMaster, validationBrief } from './sanad-cv-validation-helpers';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { masterToCvV2, renderMasterPdf, renderTailoredPdf, maxPagesFor } from '../sanad/cv/render-master';
import { tailorFromMaster } from '../sanad/cv/tailor-code';
import { checkCvPdf } from '../sanad/cv/pdf-gate';
import { expectedPrintedStrings, presetLabels, validateTailoredCv } from '../sanad/cv/validate-cv';

async function main() {
  if (process.env.SANAD_RENDER_TESTS !== '1') { console.log('skipped: set SANAD_RENDER_TESTS=1 for local Chromium PDF gate renders'); return; }
  allowGuardedChildProcess();
  globalThis.fetch = async () => { throw new Error('Network disabled for fixture renders'); };
  // Browser requests bypass Node's L0 guard: disable background networking and abort all
  // HTTP requests before navigation. Fonts are already embedded by buildCvHtml.
  const launch = puppeteer.launch.bind(puppeteer);
  puppeteer.launch = async options => {
    const browser = await launch({ ...options, args: [...(options?.args ?? []), '--disable-background-networking',
      '--disable-component-update', '--disable-sync', '--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND'] });
    const newPage = browser.newPage.bind(browser);
    browser.newPage = async () => {
      const page = await newPage(); await page.setRequestInterception(true);
      page.on('request', request => { if (/^(data:|about:|blob:)/.test(request.url())) void request.continue(); else void request.abort(); });
      return page;
    };
    return browser;
  };
  const nowMs = Date.parse('2026-11-23T12:00:00Z');
  let min = Infinity, renders = 0, popplerMissing = false;
  const failed: string[] = [], disagreements: string[] = [];
  try {
    for (let i = 0; i < MASTER_CV_FIXTURES.length; i++) {
      const f = MASTER_CV_FIXTURES[i], master = validationMaster(i), brief = validationBrief(i === 3 ? 2 : i === 4 ? 4 : i === 1 ? 3 : 0);
      const tailored = tailorFromMaster(master, brief, { years: f.years });
      const lang: 'ar' | 'en' = master.lang === 'ar' ? 'ar' : 'en';
      const full = { ...tailored, sections: master.sections, lang };
      // Validate exactly the mapper that is passed to the production renderer.
      assert(masterToCvV2(master, { lang, years: f.years }));
      for (const [kind, selection] of [['master', full], ['tailored', tailored]] as const) {
        assert(validateTailoredCv({ master, selection, lang: selection.lang }).ok, `mapping ${i}/${kind}`);
        const rendered = kind === 'master' ? await renderMasterPdf(master, { lang, years: f.years, nowMs })
          : await renderTailoredPdf(master, selection, { years: f.years, nowMs });
        const result = await checkCvPdf(rendered.pdf, { strings: expectedPrintedStrings(master, selection, selection.lang),
          labels: presetLabels(selection.lang), maxPages: maxPagesFor(f.years, master, nowMs) });
        console.log(`render ${f.id}/${kind}: pages=${result.pages}; minFontPt=${result.minFontPt}; warnings=${result.warnings.join(',') || 'none'}; problems=${result.problems.join(',') || 'none'}; disagreement=${result.disagreement}`);
        if (result.engines.poppler.problems.includes('engine_error') && result.engines.poppler.version === null) {
          popplerMissing = true;
          assert(!result.ok, 'poppler missing must fail closed');
        }
        if (result.disagreement) disagreements.push(`${f.id}/${kind}`);
        if (!result.ok) failed.push(`${f.id}/${kind}`);
        min = Math.min(min, result.minFontPt ?? Infinity); renders++;
      }
    }
  } finally { puppeteer.launch = launch; }
  console.log(`Chromium PDF gate: ${renders - failed.length}/${renders} renders passed; measured minimum=${min.toFixed(3)} pt`);
  if (popplerMissing) {
    console.log('poppler missing: combined gate failed closed');
    if (!process.env.SANAD_POPPLER_BIN) return;
  }
  assert.equal(disagreements.length, 0, `Engine disagreements: ${disagreements.join(', ')}`);
  assert.equal(failed.length, 0, `PDF gate failures: ${failed.join(', ')}`);
}
main().catch(error => { console.error(error instanceof Error ? error.message : 'Render test failed'); process.exitCode = 1; });
