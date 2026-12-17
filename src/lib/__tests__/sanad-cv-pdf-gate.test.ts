import './sanad-test-guard';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { checkCvPdf, matchPdfJsText, zeroAdvance, type PdfJsProblem, type PdfExpectation } from '../sanad/cv/pdf-gate';
import { smallPdf, unicodePdf } from './sanad-cv-pdf-helpers';
import type { PopplerRunner } from '../sanad/cv/pdf-poppler';
import { MASTER_REVIEW_MAX_PAGES, maxPagesFor } from '../sanad/cv/render-master';
import { fixtureMaster } from './sanad-cv-helpers';
import { sanadLog } from '../sanad/redact';

const fakePoppler = (text: string, pages = 1): PopplerRunner => async (_file, args) => ({
  stdout: args[0] === '-v' ? 'pdftotext version 26.09.0' : args[0] === '-enc' ? text : `Pages: ${pages}\n`, stderr: '',
});

async function main() {
  const log = mock.method(sanadLog, 'warn', () => {});
  let count = 0;
  const base: PdfExpectation = { strings: ['Approved content'], labels: ['Education'], maxPages: 1 };
  const check = async (pdf: Uint8Array, problems: PdfJsProblem[], patch: Partial<PdfExpectation> = {}) => {
    const expected = { ...base, ...patch };
    // Existing geometry/visual-Arabic regressions inspect their independent engine.
    const r = (await checkCvPdf(pdf, expected, { poppler: fakePoppler(`${[...expected.strings, ...expected.labels].join('\n')}\f`) })).engines.pdfjs; count++;
    for (const p of problems) assert(r.problems.includes(p), `case ${count}: expected ${p}, got ${r.problems.join(',')}`);
    if (!problems.length) assert(r.ok, `case ${count}: ${r.problems.join(',')}; synthetic input=${JSON.stringify(expected.strings)}`);
    else assert(!r.ok);
    return r;
  };
  // Measured pdf.js-like runs from Chromium: prefix and Latin word share one token.
  // The text-only seam is the same matcher used after mandatory geometry checks.
  const mixed = 'محلل بيانات يستخدم Power BI وSQL.';
  const runs = ['sqlو ', 'Power ', 'BI ', 'مدختسي ', 'تانايب ', 'للحم'];
  const matchRuns = (items: string[], text = mixed) => matchPdfJsText([[items.map(str => ({ str }))]], { strings: [text], labels: [] });
  assert.deepEqual(matchRuns(runs).missing, []); assert.deepEqual(matchRuns(runs).extra, []);
  assert.deepEqual(matchRuns(runs).warnings, ['arabic_visual_text_layer']);
  const repeatedWord = matchPdfJsText([[ [{ str: 'يستخدم' }], runs.map(str => ({ str })) ]],
    { strings: [mixed, 'يستخدم'], labels: [] });
  assert.deepEqual(repeatedWord.missing, []); assert.deepEqual(repeatedWord.extra, []);
  for (const altered of [
    runs.filter(word => word !== 'تانايب '), // genuinely absent word
    ['sqlو ', 'Power ', 'BI ', 'تانايب ', 'مدختسي ', 'للحم'], // Arabic words swapped
    ['sqlو ', 'BI ', 'Power ', 'مدختسي ', 'تانايب ', 'للحم'], // Latin words swapped
    ['sql ', ...runs.slice(1)], // missing Arabic conjunction
    runs.map(word => word === 'BI ' ? 'B ' : word), // clipped Latin word
  ]) assert.deepEqual(matchRuns(altered).missing, [mixed]);
  assert.deepEqual(matchRuns([...runs, ' Invented']).extra, ['invented']);
  assert.deepEqual(matchRuns(['Power BI sqlو مدختسي تانايب للحم']).missing, [mixed], 'Latin blocks cannot trade places');
  assert.deepEqual(matchPdfJsText([[runs.slice(0, 3).map(str => ({ str })), runs.slice(3).map(str => ({ str }))]],
    { strings: [mixed], labels: [] }).missing, [mixed], 'script reconstruction cannot borrow from another line');
  // 2026-12-17 prod Chromium: a customer summary with «Excel وSAP» that wraps is visual on BOTH lines; read in
  // order once each line's runs are reversed. Reordered lines/words or a lost word still fail.
  const wrappedSummary = 'محاسب يعمل على Excel وSAP، ومهتم بتطوير التقارير الشهرية.';
  const visualWrap = ['ريوطتب متهمو ،SAPو Excel ىلع لمعي بساحم', '.ةيرهشلا ريراقتلا'];
  const matchWrap = (lines: string[]) => matchPdfJsText([lines.map(str => [{ str }])], { strings: [wrappedSummary], labels: [] });
  assert.deepEqual(matchWrap(visualWrap).missing, []); assert.deepEqual(matchWrap(visualWrap).extra, []);
  for (const altered of [
    [...visualWrap].reverse(), // lines out of order
    ['ريوطتب متهمو ،Excelو SAP ىلع لمعي بساحم', visualWrap[1]], // Latin words swapped
    ['ريوطتب متهمو ،SAPو Excel لمعي ىلع بساحم', visualWrap[1]], // Arabic words swapped
    [visualWrap[0], 'ريراقتلا'], // word lost on the second line
  ]) assert.deepEqual(matchWrap(altered).missing, [wrappedSummary], JSON.stringify(altered));
  for (const [expected, visual] of [['وExcel', 'Excelو'], ['بـPython', 'Pythonب'], ['والـCRM', 'CRMلاو']]) {
    assert.deepEqual(matchRuns([visual, ' مدختسي'], `يستخدم ${expected}`).missing, []);
  }
  assert.deepEqual(matchRuns([mixed]).missing, []); // boundaries also split on expected side
  assert.deepEqual(matchPdfJsText([[runs.map(str => ({ str }))]], { strings: [mixed, mixed], labels: [] }).missing, [mixed]);

  await check(unicodePdf(mixed), [], { strings: [mixed], labels: [] });
  await check(unicodePdf(mixed, { clip: true }), ['clipped'], { strings: [mixed], labels: [] });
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
  // The text layer still contains these strings even when CSS-like clips hide ink.
  for (const rule of ['W', 'W*']) {
    await check(smallPdf([[{ text: 'Approved content', before: `q 20 230 180 50 re ${rule} n`, after: 'Q' }]]), []);
    for (const rect of ['20 100 180 50', '20 230 30 50', '20 248 180 4', '20 230 0 50']) {
      const clippedPdf = smallPdf([[{ text: 'Approved content', before: `q ${rect} re ${rule} n`, after: 'Q' }]]);
      const result = await checkCvPdf(clippedPdf, { ...base, labels: [] }, { poppler: fakePoppler('Approved content\f') });
      assert(result.engines.pdfjs.problems.includes('clipped'), rect);
      assert(!result.ok); assert(result.problems.includes('pdfjs:clipped')); assert(result.engines.poppler.ok); count++;
    }
  }
  // Clips are fixed in device space, with save/restore scope and nested intersections.
  await check(smallPdf([[{ text: 'Approved content',
    before: 'q 20 230 180 50 re W n q 0 0 1 1 re W n Q', after: 'Q' }]]), []);
  await check(smallPdf([[{ text: 'Approved content',
    before: 'q 0 0 1 1 re W n Q', after: '' }]]), []);
  await check(smallPdf([[{ text: 'Approved content',
    before: 'q 20 230 180 50 re W n q 20 230 30 50 re W n', after: 'Q Q' }]]), ['clipped']);
  await check(smallPdf([[{ text: 'Approved content',
    before: 'q 0 1 -1 0 300 0 cm 20 230 180 50 re W n', after: 'Q' }]]), []);
  await check(smallPdf([[{ text: 'Approved content',
    before: 'q 0 1 -1 0 300 0 cm 20 230 30 50 re W n', after: 'Q' }]]), ['clipped']);
  await check(smallPdf([[{ text: 'Approved content',
    before: 'q 20 230 180 50 re W n 1 0 0 1 180 0 cm', after: 'Q' }]]), ['clipped']);
  // Unknown curved/polygon clips and even-odd holes fail closed; restored scopes pass.
  for (const path of ['20 230 m 200 230 l 100 280 l h', '20 230 m 30 250 150 270 200 230 c h',
    '20 230 180 50 re 30 240 50 20 re']) {
    await check(smallPdf([[{ text: 'Approved content', before: `q ${path} W* n`, after: 'Q' }]]), ['clipped']);
    await check(smallPdf([[{ text: 'Approved content', before: `q ${path} W* n Q` }]]), []);
  }
  // Per-glyph advance must include TJ adjustments and separate showText operations.
  await check(smallPdf([[{ text: 'Approved', before: 'q 20 230 70 50 re W n' },
    { text: 'content', x: 100, after: 'Q' }]]), ['clipped']);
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
  // Synthetic LTR run followed by a mixed Arabic run, both containing the same Latin word.
  // Its page-local multiset must leave the earlier Latin sequence's shared word available.
  const sharedRuns = ['Oak / Pine Pad | ', ' | عضو (Pine Aid Team)'];
  const sharedExpected = { strings: ['عضو (Pine Aid Team)', 'Oak / Pine Pad'], labels: [] };
  await check(unicodePdf(sharedRuns), [], sharedExpected);
  await check(unicodePdf(sharedRuns), [], { ...sharedExpected, strings: [...sharedExpected.strings].reverse() });
  // Reserving sequences neither hides invented/duplicated words nor permits Latin reordering.
  const sharedExtra = await check(unicodePdf(sharedRuns.join('') + ' Fake'), ['extra_text'], sharedExpected);
  assert.deepEqual(sharedExtra.extra, ['fake']);
  const sharedDuplicate = await check(unicodePdf(sharedRuns.join('') + ' Pine'), ['extra_text'], sharedExpected);
  assert.deepEqual(sharedDuplicate.extra, ['pine']);
  await check(unicodePdf([sharedRuns[0], sharedRuns[1].replace('Pine ', '')]), ['missing_text'], sharedExpected);
  await check(unicodePdf(['Oak / Pad Pine | ', sharedRuns[1]]),
    ['missing_text', 'extra_text'], sharedExpected);
  const chromiumRuns = ['\ufe96', '\ufecc', '\ufe9f', 'ار'];
  const splitExpected = { strings: ['راجعت'], labels: [] };
  const split = await check(unicodePdf(chromiumRuns), [], splitExpected);
  assert.deepEqual(split.warnings, ['arabic_visual_text_layer']);
  await check(unicodePdf(chromiumRuns.slice(0, 3)), ['missing_text'], splitExpected);
  await check(unicodePdf('٢٠١٩'), [], { strings: ['2019'], labels: [] });
  // Production 2026-11-30: around a tashkeel run pdf.js inserts a fake space of ~0.00002 inside one word
  // («تنفيذيًا» → «تنفيذي» + «ا»). No advance = no visible break; real spaces (~2.6) and unknown widths still break.
  assert.equal(zeroAdvance({ width: 0.000023582999998165433 }), true); assert.equal(zeroAdvance({ width: 0 }), true);
  for (const width of [2.64, 0.5, 0.01, Number.NaN, Infinity]) assert.equal(zeroAdvance({ width }), false, `width ${width}`);
  await check(new Uint8Array([1, 2, 3]), ['unreadable']);
  await check(smallPdf([[]]), ['unreadable']);
  await check(good, ['unreadable'], { maxPages: Number.NaN });
  await check(good, ['unreadable'], { minFontPt: Number.NaN });
  const both = await checkCvPdf(good, base, { poppler: fakePoppler('Education\nApproved content\f') });
  assert(both.ok); assert(!both.disagreement); assert(both.engines.pdfjs.ok); assert(both.engines.poppler.ok);
  const bothFail = await checkCvPdf(good, { ...base, strings: ['Approved content', 'Missing'] },
    { poppler: fakePoppler('Education\nApproved content\f') });
  assert(!bothFail.ok); assert(!bothFail.disagreement); assert.deepEqual(bothFail.problems, ['missing_text']);
  // An agreeing rejection is logged too, with codes and counts only (missing strings are customer text).
  assert.deepEqual(log.mock.calls.at(-1)?.arguments, ['pdf_gate', 'rejected',
    { codes: ['missing_text'], pages: 1, missing: [1, 1], extra: [0, 0] }]);
  assert(!JSON.stringify(log.mock.calls.at(-1)?.arguments).includes('Missing'));
  const bothExtra = await checkCvPdf(smallPdf([[{ text: 'Approved content extra extra' }]]), base,
    { poppler: fakePoppler('Approved content extra extra\f') });
  // pdf.js reports words; poppler reports the leftover letters as one run.
  assert.deepEqual(bothExtra.engines.pdfjs.extra, ['extra', 'extra']); assert.deepEqual(bothExtra.engines.poppler.extra, ['extraextra']);
  assert.deepEqual(bothExtra.problems, ['extra_text']);
  const strictFail = await checkCvPdf(good, base, { poppler: fakePoppler('Education\ncontent Approved\f') });
  assert(!strictFail.ok); assert(strictFail.disagreement); assert(strictFail.problems.includes('engine_disagreement'));
  assert(strictFail.problems.includes('poppler:missing_text'));
  assert.deepEqual(log.mock.calls.at(-1)?.arguments, ['pdf_gate', 'engine_disagreement', { codes: strictFail.problems }]);
  const geometryFail = await checkCvPdf(smallPdf([[{ text: 'Approved content', size: 7 }]]), base,
    { poppler: fakePoppler('Approved content\f') });
  assert(!geometryFail.ok); assert(geometryFail.disagreement); assert(geometryFail.problems.includes('engine_disagreement'));
  assert(geometryFail.problems.includes('pdfjs:font_too_small'));
  const mismatch = await checkCvPdf(good, { ...base, maxPages: 2 }, { poppler: fakePoppler('Education\nApproved content\f\f', 2) });
  assert(mismatch.engines.pdfjs.ok && mismatch.engines.poppler.ok); assert(!mismatch.ok);
  assert(mismatch.disagreement); assert(mismatch.problems.includes('page_count_mismatch')); assert.equal(mismatch.pages, 0);
  const reorderedArabic = await checkCvPdf(unicodePdf([...'سنوات خمس خبرة'].reverse().join('')),
    // A whole-run reversal is poppler's visual word order and passes; a partial reorder must not.
    { strings: ['خبرة خمس سنوات'], labels: [], maxPages: 1 }, { poppler: fakePoppler('خمس خبرة سنوات\f') });
  assert(reorderedArabic.engines.pdfjs.ok); assert(!reorderedArabic.engines.poppler.ok); assert(reorderedArabic.disagreement);
  // Cross-engine duration proof: Poppler may exchange whole numeric tokens only
  // when pdf.js has an exact contiguous logical/visual sequence for this same string.
  const durations = [
    ['أغسطس 2016 – فبراير 2017 (75 ساعة تدريبية)', 'اغسطس 2016 فبراير 75 2017 ساعه تدريبيه'],
    ['يناير ٢٠٢٠ – ديسمبر ٢٠٢٣ (٣ سنوات و١١ شهراً)', 'يناير 2020 ديسمبر 3 2023 سنوات و11 شهرا'],
    ['يناير ٢٠٢٦ – يوليو ٢٠٢٦ (٦ أشهر)', 'يناير 2026 يوليو 6 2026 اشهر'],
  ];
  for (const [text, output] of durations) {
    const expectation = { strings: [text], labels: [], maxPages: 1 };
    const accepted = await checkCvPdf(unicodePdf(text), expectation, { poppler: fakePoppler(`${output}\f`) });
    assert(accepted.ok, `duration control: ${JSON.stringify(accepted.problems)}`);
    for (const changed of [output.replace(/ 2017/u, ''), output.replace(/ 2023/u, ''), output.replace(/ 6 /u, ' 7 ')]) {
      if (changed === output) continue;
      assert(!(await checkCvPdf(unicodePdf(text), expectation, { poppler: fakePoppler(`${changed}\f`) })).ok);
    }
  }
  const [duration, reorderedNumbers] = durations[0];
  const durationExpect = { strings: [duration], labels: [], maxPages: 1 };
  // Same word inventory, but pdf.js has a partial word reorder: no exact proof.
  const shuffledDate = duration.replace('ساعة تدريبية', 'تدريبية ساعة');
  const noProof = await checkCvPdf(unicodePdf(shuffledDate), durationExpect, { poppler: fakePoppler(`${reorderedNumbers}\f`) });
  assert(noProof.engines.pdfjs.ok); assert(!noProof.engines.poppler.ok); assert(!noProof.ok);
  const absentNumber = await checkCvPdf(unicodePdf(duration.replace('2017', '')), durationExpect,
    { poppler: fakePoppler(`${reorderedNumbers}\f`) });
  assert(!absentNumber.ok); assert(!absentNumber.engines.poppler.ok);
  const reorderedWords = reorderedNumbers.replace('ساعه تدريبيه', 'تدريبيه ساعه');
  assert(!(await checkCvPdf(unicodePdf(duration), durationExpect, { poppler: fakePoppler(`${reorderedWords}\f`) })).ok);
  // An intact but clipped text layer cannot authorize the number tolerance.
  const clippedDuration = await checkCvPdf(unicodePdf(duration, { clip: true }), durationExpect,
    { poppler: fakePoppler(`${reorderedNumbers}\f`) });
  assert(!clippedDuration.ok); assert(clippedDuration.engines.pdfjs.problems.includes('clipped'));
  assert(!clippedDuration.engines.poppler.ok);

  // Full review masters accept 2–3 pages, still reject 4; applications retain 1–2.
  for (const pages of [2, 3, 4]) {
    const pdf = smallPdf(Array.from({ length: pages }, (_, i) => [{ text: `Page ${i + 1}` }]));
    const strings = Array.from({ length: pages }, (_, i) => `Page ${i + 1}`);
    const result = await checkCvPdf(pdf, { strings, labels: [], maxPages: MASTER_REVIEW_MAX_PAGES },
      { poppler: fakePoppler(strings.map(s => `${s}\f`).join(''), pages) });
    assert.equal(result.ok, pages <= 3); assert.equal(result.problems.includes('too_many_pages'), pages > 3);
    const master = await fixtureMaster();
    const tailored = await checkCvPdf(pdf, { strings, labels: [], maxPages: maxPagesFor(8, master, 0) },
      { poppler: fakePoppler(strings.map(s => `${s}\f`).join(''), pages) });
    assert.equal(tailored.ok, pages <= 2);
  }
  const absent = await checkCvPdf(good, base, { poppler: async () => { throw Object.assign(new Error('fixture'), { code: 'ENOENT' }); } });
  assert(!absent.ok); assert(absent.problems.includes('poppler:engine_error'));
  log.mock.restore();
  console.log(`PDF gate: ${count} generated PDF checks passed; measured synthetic minimum=7 pt`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
