import './sanad-test-guard';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { mock } from 'node:test';
import { checkPopplerPdf, hasSplitArabicWords, numericRangeReversed, popplerBin, type PopplerRunner, type PopplerProblem } from '../sanad/cv/pdf-poppler';
import type { PdfExpectation } from '../sanad/cv/pdf-gate';

async function main() {
  const pdf = new Uint8Array([1, 2, 3]);
  const base: PdfExpectation = { strings: ['Approved content'], labels: ['Education'], maxPages: 1 };
  let count = 0;
  const fake = (text: string, pages = '1'): PopplerRunner => async (_file, args, options) => {
    assert.deepEqual(options, { encoding: 'utf8', timeout: 15_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    if (args[0] === '-v') return { stdout: '', stderr: 'pdftotext version 26.09.0\nCopyright fixture' };
    if (args[0] === '-enc') {
      assert.deepEqual([args[0], args[1], args[3]], ['-enc', 'UTF-8', '-']);
      assert.deepEqual(new Uint8Array(await fs.readFile(args[2])), pdf);
      return { stdout: text, stderr: '' };
    }
    assert.equal(args.length, 1);
    return { stdout: `Title: fixture\nPages: ${pages}\n`, stderr: '' };
  };
  const check = async (text: string, problems: PopplerProblem[] = [], patch: Partial<PdfExpectation> = {}, pages = '1', exact: string[] = []) => {
    const result = await checkPopplerPdf(pdf, { ...base, ...patch }, { poppler: fake(text, pages), pdfjsExactStrings: Promise.resolve(new Set(exact)) }); count++;
    assert.deepEqual([...result.problems].sort(), [...problems].sort());
    assert.equal(result.ok, !problems.length); assert.equal(result.engine, 'poppler');
    assert.equal(result.version, '26.09.0');
    return result;
  };
  assert.equal(popplerBin('pdftotext', {}), 'pdftotext');
  assert.equal(popplerBin('pdfinfo', { SANAD_POPPLER_BIN: 'fixture dir' }), join('fixture dir', 'pdfinfo'));
  // B2: the prose checker sees the same letters; identifier punctuation must still match.
  for (const [expected, altered] of [
    ['ali.salem@example.com', 'ali-salem@example.com'],
    ['+20 100 000 0000', '+20-100-000-0000'],
    ['https://example.com/a-b', 'https://example.com/a.b'],
    ['https://example.com/Path', 'https://example.com/path'],
  ]) {
    const patch = { strings: [expected], identifiers: [expected], labels: [] };
    await check(`${expected}\f`, [], patch);
    const r = await check(`${altered}\f`, ['missing_text'], patch);
    assert.deepEqual(r.missing, [expected], 'B2-exact-identifier');
  }
  await check('ALI.SALEM@EXAMPLE.COM\f', [], { strings: ['ali.salem@example.com'], identifiers: ['ali.salem@example.com'], labels: [] });
  await check('https://EXAMPLE.COM/Path\f', [], { strings: ['https://example.com/Path'], identifiers: ['https://example.com/Path'], labels: [] });
  await check('ali. salem@ example.com\f', [], { strings: ['ali.salem@example.com'], identifiers: ['ali.salem@example.com'], labels: [] });
  await check('Education\nApproved\ncontent\n\f');
  await check('content Approved\f', ['missing_text', 'extra_text']);
  const ar = { strings: ['خبرة خمس سنوات'], labels: [] };
  await check('خبرة خمس سنوات\f', [], ar);
  // pdftotext emits an Arabic run inside a left-to-right line in visual WORD order: a whole-run reversal is
  // accepted, any other reordering (which pdf.js's multiset would tolerate) is not.
  await check('سنوات خمس خبرة\f', [], ar);
  await check('خمس خبرة سنوات\f', ['missing_text', 'extra_text'], ar);
  await check('Cairo مصر،القاهرة\f', [], { strings: ['Cairo', 'القاهرة، مصر'], labels: [] });
  // Skill-group labels share a line with their skills (owner 4-أ, caught by the render gate Dec 22). Only at the line's
  // edge, against approved text; anywhere else, or twice, the words are extra text. Ordinary headings stay whole lines.
  const skills = { strings: ['AutoCAD', 'Teamwork'], labels: ['Software & Tools:', 'Soft Skills:', 'Education'] };
  await check('Software & Tools: AutoCAD\nSoft Skills: Teamwork\f', [], skills);
  await check('Software & Tools: AutoCAD\nSoft Skills: Teamwork\nSoft Skills: Leadership\f', ['extra_text'], skills);
  await check('Education AutoCAD\nTeamwork\f', ['extra_text'], skills);
  const arSkills = { strings: ['حساب الأحمال', 'ETAP'], labels: ['مهارات فنية:'] };
  await check('مهارات فنية: حساب الأحمال، ETAP\f', [], arSkills);
  await check('ETAP ، حساب الأحمال :مهارات فنية\f', [], arSkills);
  await check('حساب الأحمال مهارات فنية ETAP\f', ['extra_text'], arSkills);
  // A letters-free range on an Arabic line prints right-to-left (production 2026-11-30: «2011-2013» → «2013-2011»).
  // Its parts may come in reverse order, each intact; scrambled digits or a range with letters still fail.
  const range = { strings: ['د. إبراهيم الفقي', '2011-2013'], labels: [] };
  await check('د . إبراهيم الفقي • 2013-2011\f', [], range);
  await check('د . إبراهيم الفقي • 2011-2013\f', [], range);
  await check('د . إبراهيم الفقي • 2031-2011\f', ['missing_text', 'extra_text'], range);
  await check('د . إبراهيم الفقي • 2013\f', ['missing_text', 'extra_text'], range);
  await check('03/2013 - 01/2011\f', [], { strings: ['01/2011 - 03/2013'], labels: [] });
  await check('2013 – 2011\f', [], { strings: ['2011 – 2013'], labels: [] });
  await check('Jan 2013 - Jan 2011\f', ['missing_text', 'extra_text'], { strings: ['Jan 2011 - Jan 2013'], labels: [] });
  assert.equal(numericRangeReversed('2011-2013'), '20132011');
  assert.equal(numericRangeReversed('01/2011 - 03/2013'), '032013012011');
  for (const text of ['2019', 'يناير 2011 - 2013', 'Jan 2011-2013', '-']) assert.equal(numericRangeReversed(text), null, text);
  const duration = 'أغسطس 2016 – فبراير 2017 (75 ساعة تدريبية)';
  const reorderedDuration = 'اغسطس 2016 فبراير 75 2017 ساعه تدريبيه';
  const durationPatch = { strings: [duration], labels: [] };
  // Standalone Poppler and proof for a DIFFERENT expected string cannot authorize it.
  await check(`${reorderedDuration}\f`, ['missing_text', 'extra_text'], durationPatch);
  await check(`${reorderedDuration}\f`, ['missing_text', 'extra_text'], durationPatch, '1', ['Different string']);
  await check(`${reorderedDuration}\f`, [], durationPatch, '1', [duration]);
  for (const altered of [
    reorderedDuration.replace('2017', ''),
    reorderedDuration.replace('2017', '2071'), // whole number, never scrambled digits
    reorderedDuration.replace('75', '2017'), // multiplicities matter
    reorderedDuration.replace('ساعه تدريبيه', 'تدريبيه ساعه'),
    reorderedDuration.replace('فبراير', ''),
    reorderedDuration.replace('فبراير', 'فبر اير'), // intact-word check still applies
    reorderedDuration.replace('75 2017', '75\n2017'), // exception cannot span lines
  ]) {
    const rejected = await checkPopplerPdf(pdf, { ...base, ...durationPatch },
      { poppler: fake(`${altered}\f`), pdfjsExactStrings: Promise.resolve(new Set([duration])) });
    assert(!rejected.ok, `duration rejected: ${altered}`);
  }
  await check(`${reorderedDuration} مزور\f`, ['extra_text'], durationPatch, '1', [duration]);
  await check(`${reorderedDuration}\f`, ['missing_text'], { strings: [duration, duration], labels: [] }, '1', [duration]);
  // A consumed intact line cannot authorize an identical compact substring
  // assembled across two later lines; candidates stay pinned to their source offsets.
  await check(`${reorderedDuration}\n${reorderedDuration.replace('75 2017', '75\n2017')}\f`,
    ['missing_text', 'extra_text'], { strings: [duration, duration], labels: [] }, '1', [duration]);
  await check(`${reorderedDuration.replace('75', '99')}\nوثيقة رقم 75\f`, ['missing_text', 'extra_text'],
    { strings: [duration, 'وثيقة رقم 99'], labels: [] }, '1', [duration]);
  const noDuration = 'أغسطس 2016 – فبراير 2017';
  await check('اغسطس 2017 فبراير 2016\f', ['missing_text', 'extra_text'],
    { strings: [noDuration], labels: [] }, '1', [noDuration]);
  const englishDuration = 'August 2016 February 2017 (75 hours)';
  await check('August 2016 February 75 2017 hours\f', ['missing_text', 'extra_text'],
    { strings: [englishDuration], labels: [] }, '1', [englishDuration]);
  const gluedDuration = 'يناير ٢٠٢٠ – ديسمبر ٢٠٢٣ (٣ سنوات و١١ شهراً)';
  await check('يناير 2020 ديسمبر 3 2023 سنوات و11 شهرا\f', [],
    { strings: [gluedDuration], labels: [] }, '1', [gluedDuration]);
  const controlledDuration = 'يناير \u202a 2020\u202cديسمبر \u202a 3( 2023\u202cسنوات و\u202a 11\u202cشهرا)';
  await check(`${controlledDuration}\f`, [], { strings: [gluedDuration], labels: [] }, '1', [gluedDuration]);
  for (const changed of [
    controlledDuration.replace(' 11', ' 12'),
    controlledDuration.replace(' 11', ''),
    controlledDuration.replace(' 11', '\n11'),
    controlledDuration.replace(' 3( 2023', ' 3(\n2023'),
    controlledDuration.replace('سنوات', 'شهرا').replace('شهرا)', 'سنوات)'),
  ]) {
    const rejected = await checkPopplerPdf(pdf, { ...base, strings: [gluedDuration], labels: [] },
      { poppler: fake(`${changed}\f`), pdfjsExactStrings: Promise.resolve(new Set([gluedDuration])) });
    assert(!rejected.ok, `controlled duration rejected: ${changed}`);
  }
  await check('يناير 2020 ديسمبر 3 2023 سنوات و 11 شهرا\f', ['missing_text', 'extra_text'],
    { strings: [gluedDuration], labels: [] }, '1', [gluedDuration]);
  await check('يناير 2020 ديسمبر 11 2023 سنوات و3 شهرا\f', ['missing_text', 'extra_text'],
    { strings: [gluedDuration], labels: [] }, '1', [gluedDuration]);
  // Kerning gaps now fail before the inventory normalizer removes whitespace.
  await check('أعددت تقارير الشهرية\f', [], { strings: ['أعددت تقارير الشهرية'], labels: [] });
  await check('أعددت تقار ير الشهر ية\f', ['split_words'], { strings: ['أعددت تقارير الشهرية'], labels: [] });
  await check('أعددت تقار ير الشهر ية مزورة\f', ['split_words', 'extra_text'], { strings: ['أعددت تقارير الشهرية'], labels: [] });
  for (const [word, split] of [['تقارير', 'تقار ير'], ['بكالوريوس', 'بكالور يوس'], ['مؤسسًا', 'مؤس سًا'], ['تقارير', 'ت قا ر ير']]) {
    await check(`${split}\f`, ['split_words'], { strings: [word], labels: [] });
    await check(`${word}\f`, [], { strings: [word], labels: [] });
    assert(hasSplitArabicWords([word], `\u202b${split}\u202c`));
  }
  assert(hasSplitArabicWords(['تقارير تقارير'], 'تقارير تقار ير'), 'repeat cannot mask a split occurrence');
  // Production 2026-11-30: pdftotext moves the tanween inside the split; detection folds marks.
  for (const [word, split] of [['مؤسسًا', 'مؤسًس ا'], ['رئيسًا', 'رئيًس ا'], ['جنيهًا', 'جنيًه ا']]) {
    assert(hasSplitArabicWords([word], split), `moved mark: ${split}`);
    await check(`${split}\f`, ['split_words'], { strings: [word], labels: [] });
    // Printed without harakat (Sanad strips them) the intact word passes.
    await check(`${word.replace(/\p{M}/gu, '')}\f`, [], { strings: [word], labels: [] });
  }
  for (const output of ['تقارير', 'التقار ير', 'تقار،ير', 'تقار-ير', 'تقار يز', 'تقار يرية', 'تقا ر\nيز'])
    assert(!hasSplitArabicWords(['تقارير'], output), `exact word boundaries: ${output}`);
  assert(!hasSplitArabicWords(['من'], 'م ن'), 'two-letter words are excluded');
  assert(!hasSplitArabicWords(['تقار ير'], 'تقار ير'), 'existing source word breaks are preserved');
  await check('تقار يز\f', ['missing_text', 'extra_text'], { strings: ['تقارير'], labels: [] });
  await check('بكالوريوس إضافي\f', ['extra_text'], { strings: ['بكالوريوس'], labels: [] });
  // A label removes only a whole line equal to it, never part of a content line.
  await check('Approved content Education\f', ['extra_text']);
  await check('Approved content invented\f', ['extra_text']);
  await check('Approved\f', ['missing_text', 'extra_text']);
  await check('Approved content Approved content\f', ['extra_text']);
  await check('Approved content\f', ['missing_text'], { strings: ['Approved content', 'Approved content'] });
  await check('Approved content Approved content\f', [], { strings: ['Approved content', 'Approved content'] });
  await check('\ufe8e\f', ['presentation_forms'], { strings: ['ا'], labels: [] });
  await check('Approved content\ufffd\f', ['replacement_char']);
  await check('Approved content\fEducation\f', ['too_many_pages'], {}, '2');
  await check('Approved content\fEducation\f', [], { maxPages: 2 }, '2');
  // A string may continue on the next page.
  await check('Approved\fcontent\f', [], { maxPages: 2 }, '2');
  await check('Approved\finvented content\f', ['missing_text', 'extra_text'], { maxPages: 2 }, '2');
  await check('Education\n\u202bAp\u200eproved\u202c \u202acontent\u202c\u2066\u2069\u200b\ufeff\f');
  await check('\u202bخبرة خمس سنوات\u202c\f', [], ar);
  await check('• Approved | content —\f');
  await check('Approved content\f', ['engine_error'], {}, 'not-a-number');
  await check('Approved content', ['engine_error']);
  await check('Approved content\f\f', ['engine_error']);
  const files: string[] = [], binaries = 'fixture binaries & spaces';
  const argsRunner = fake('Approved content\f');
  assert((await checkPopplerPdf(pdf, base, { env: { SANAD_POPPLER_BIN: binaries }, poppler: async (file, args, options) => {
    files.push(file); return argsRunner(file, args, options);
  } })).ok);
  assert.deepEqual(files, [join(binaries, 'pdftotext'), join(binaries, 'pdfinfo'), join(binaries, 'pdftotext')]);
  const badVersion = await checkPopplerPdf(pdf, base, { poppler: async () => ({ stdout: 'unparseable', stderr: '' }) });
  assert(!badVersion.ok); assert.deepEqual(badVersion.problems, ['engine_error']); assert.equal(badVersion.version, null);
  for (const error of [Object.assign(new Error('fixture'), { code: 'ENOENT' }), Object.assign(new Error('fixture'), { killed: true, signal: 'SIGTERM' })]) {
    const spy = mock.method(fs, 'rm');
    try {
      const result = await checkPopplerPdf(pdf, base, { poppler: async () => { throw error; } });
      assert.deepEqual(result.problems, ['engine_error']); assert(!result.ok); count++;
      assert.equal(spy.mock.callCount(), 1);
      const [directory, options] = spy.mock.calls[0].arguments;
      assert.deepEqual(options, { recursive: true, force: true });
      await assert.rejects(fs.access(directory));
    } finally { spy.mock.restore(); }
  }
  // Fail after writing and reading the PDF too, not only during version discovery.
  const rmSpy = mock.method(fs, 'rm');
  let path = '', versions = 0;
  const runner: PopplerRunner = async (file, args, options) => {
    if (args[0] === '-v') { versions++; return fake('')(file, args, options); }
    if (args[0] === '-enc') { path = args[2]; throw new Error('fixture crash'); }
    return fake('')(file, args, options);
  };
  try {
    for (let i = 0; i < 2; i++) assert.deepEqual((await checkPopplerPdf(pdf, base, { poppler: runner })).problems, ['engine_error']);
    assert.equal(versions, 1); assert.equal(rmSpy.mock.callCount(), 2);
    await assert.rejects(fs.access(dirname(path)));
  } finally { rmSpy.mock.restore(); }
  console.log(`Poppler gate: ${count} strict text/error cases passed; process arguments, version cache and cleanup verified`);
}
main().catch((e) => { console.error('Poppler gate unit suite failed', e?.message?.slice(0, 600)); process.exitCode = 1; });
