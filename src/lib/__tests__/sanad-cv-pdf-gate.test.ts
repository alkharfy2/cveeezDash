import './sanad-test-guard';
import assert from 'node:assert/strict';
import { checkCvPdf, type PdfProblem, type PdfExpectation } from '../sanad/cv/pdf-gate';
import { smallPdf, unicodePdf } from './sanad-cv-pdf-helpers';

async function main() {
  let count = 0;
  const base: PdfExpectation = { strings: ['Approved content'], labels: ['Education'], maxPages: 1 };
  const check = async (pdf: Uint8Array, problems: PdfProblem[], patch: Partial<PdfExpectation> = {}) => {
    const r = await checkCvPdf(pdf, { ...base, ...patch }); count++;
    for (const p of problems) assert(r.problems.includes(p), `case ${count}: expected ${p}, got ${r.problems.join(',')}`);
    if (!problems.length) assert(r.ok, `case ${count}: ${JSON.stringify(r)}`);
    else assert(!r.ok);
    return r;
  };
  const good = smallPdf([[{ text: 'Education', y: 25 }, { text: 'Approved content' }]]);
  const clean = await check(good, []); assert.equal(clean.pages, 1); assert.equal(clean.minFontPt, 12);
  assert.deepEqual(clean.warnings, []);
  const missing = await check(good, ['missing_text'], { strings: ['Approved content', 'Missing string'] }); assert.equal(missing.missing.length, 1);
  const extra = await check(smallPdf([[{ text: 'Approved content INVENTED' }]]), ['extra_text']); assert.equal(extra.extra.length, 1);
  await check(smallPdf([[{ text: 'Approved content' }], [{ text: 'Education' }]]), ['too_many_pages']);
  await check(smallPdf([[{ text: 'Approved content', size: 7 }]]), ['font_too_small']);
  const measured = await check(smallPdf([[{ text: 'Approved content', size: 8 }]]), []); assert.equal(measured.minFontPt, 8);
  const quantised = await check(smallPdf([[{ text: 'Approved content', size: 7.995 }]]), []);
  assert.equal(quantised.minFontPt, 7.995);
  await check(smallPdf([[{ text: 'Approved content', size: 7.5 }]]), []);
  await check(smallPdf([[{ text: 'Approved content', size: 7.491 }]]), []);
  await check(smallPdf([[{ text: 'Approved content', size: 7.489 }]]), ['font_too_small']);
  await check(smallPdf([[{ text: 'Approved content', size: 9.995 }]]), [], { minFontPt: 10 });
  await check(smallPdf([[{ text: 'Approved content', size: 9.989 }]]), ['font_too_small'], { minFontPt: 10 });
  await check(smallPdf([[{ text: 'Approved content', size: 9 }]]), ['font_too_small'], { minFontPt: 10 });
  for (const coords of [{ x: -10 }, { x: 290 }, { y: 1 }, { y: 299 }, { x: 400 }, { y: -5 }, { y: 310 }])
    await check(smallPdf([[{ text: 'Approved content', ...coords }]]), ['clipped']);
  await check(smallPdf([[{ text: 'Approved content' }], [{ text: 'Education' }]]), [], { maxPages: 2 });
  for (const angle of [45, 90, 270]) await check(smallPdf([[{ text: 'Approved content', x: 150, y: 150, angle }]]), []);
  await check(smallPdf([[{ text: 'Approved', y: 50 }, { text: 'content', y: 65 }]]), []);
  await check(smallPdf([[{ text: 'content Approved' }]]), ['missing_text']);
  await check(smallPdf([[{ text: 'Approved content Approved content' }]]), ['extra_text']);
  await check(smallPdf([[{ text: 'Approved content' }]]), ['missing_text'], { strings: ['Approved content', 'Approved content'] });
  await check(smallPdf([[{ text: '- Approved content |', y: 50 }]]), []);
  for (const glyph of ['\ufb50', '\ufe8e']) {
    const r = await check(unicodePdf(glyph), [], { strings: [glyph.normalize('NFKC')], labels: [] });
    assert.deepEqual(r.warnings, ['arabic_visual_text_layer']);
  }
  await check(unicodePdf('\ufffd'), ['replacement_char'], { strings: [], labels: [] });
  // This minimal PDF writer positions glyphs in visual order; pdf.js applies bidi.
  await check(unicodePdf([...'سنوات خمس خبرة'].reverse().join('')), [], { strings: ['خبرة خمس سنوات'], labels: [] });
  await check(unicodePdf([...'خبرة ٥ سنوات'].reverse().join('')), [], { strings: ['خبرة 5 سنوات'], labels: [] });
  // pdf.js bidi reorders this glyph stream, retaining reversed words and mixing
  // logical hamza words with visual words, as in Chromium's cost/electrical PDFs.
  const visual = 'رياني أول ةرادإ رياني';
  const arabic = { strings: ['يناير أول إدارة يناير'], labels: [] };
  const visualResult = await check(unicodePdf(visual), [], arabic);
  assert.deepEqual(visualResult.warnings, ['arabic_visual_text_layer']);
  const planted = await check(unicodePdf(`${visual} ةفاضإ`), ['extra_text'], arabic);
  assert.equal(planted.extra.length, 1);
  await check(unicodePdf('رياني أول ةرادإ'), ['missing_text'], arabic);
  const duplicate = await check(unicodePdf(`${visual} رياني`), ['extra_text'], arabic);
  assert.equal(duplicate.extra.length, 1);
  await check(unicodePdf(visual), [], { strings: ['يناير أول إدارة'], labels: ['يناير'] });
  await check(unicodePdf('رياني أول ةرادإ'), [], { strings: ['يناير أول إدارة'], labels: [] });
  // Mixed-language strings use exact Latin spellings even when Arabic is reversed.
  await check(unicodePdf('رياني SAP أول'), [], { strings: ['يناير SAP أول'], labels: [] });
  await check(unicodePdf('رياني PAS أول'), ['missing_text', 'extra_text'], { strings: ['يناير SAP أول'], labels: [] });
  const chromiumRuns = ['\ufe96', '\ufecc', '\ufe9f', 'ار'];
  const splitExpected = { strings: ['راجعت'], labels: [] };
  const split = await check(unicodePdf(chromiumRuns), [], splitExpected);
  assert.deepEqual(split.warnings, ['arabic_visual_text_layer']);
  await check(unicodePdf(chromiumRuns.slice(0, 3)), ['missing_text'], splitExpected);
  await check(unicodePdf('٢٠١٩'), [], { strings: ['2019'], labels: [] });
  await check(new Uint8Array([1, 2, 3]), ['unreadable']);
  await check(smallPdf([[]]), ['unreadable']);
  await check(good, ['unreadable'], { maxPages: Number.NaN });
  await check(good, ['unreadable'], { minFontPt: Number.NaN });
  console.log(`PDF gate: ${count} generated PDF checks passed; measured synthetic minimum=7 pt`);
}
main().catch(error => { console.error(error instanceof Error ? error.message : 'PDF gate logic test failed'); process.exitCode = 1; });
