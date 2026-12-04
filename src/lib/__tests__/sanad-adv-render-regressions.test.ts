import './sanad-test-guard';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { jsPDF, GState } from 'jspdf';
import { checkCvPdf, matchPdfJsText, type PdfExpectation } from '../sanad/cv/pdf-gate';
import { checkPopplerPdf, type PopplerRunner } from '../sanad/cv/pdf-poppler';
import { smallPdf } from './sanad-cv-pdf-helpers';
import { presetLabels } from '../sanad/cv/labels';
import { clauseNeedsTranslation, usableClause } from '../sanad/cv/clause-language';
import { makeClause } from '../sanad/cv/master';
import { sanadLog } from '../sanad/redact';

const expected = (strings: string[], labels: string[] = []): PdfExpectation => ({strings, labels, maxPages: 2});
const poppler = (pages: string[]): PopplerRunner => async (_file, args) => ({
  stdout: args[0] === '-v' ? 'pdftotext version 22.12.0' : args[0] === '-enc'
    ? pages.map(p => `${p}\f`).join('') : `Pages: ${pages.length}\n`, stderr: '',
});
const textPages = (pages: string[][]) => pages.map(lines => lines.map(str => [{str}]));
const printed = (lines: string[]) => smallPdf([lines.map((text,i) => ({text, y: 25 + i * 20}))]);

async function main() {
  const log = mock.method(sanadLog, 'warn', () => {});
  try {
    // ADV-1: each engine must retain the identity, not merely let its peer reject.
    for (const [tool, changed] of [['C++','C#'], ['C#','C'], ['F#','F'], ['.NET','NET'],
      ['Node.js','Node-js'], ['ASP.NET','ASP-NET'], ['A+','A'], ['B2B','B2-B']]) {
      const control = await checkCvPdf(printed([tool]), expected([tool]), {poppler: poppler([tool])});
      assert(control.ok, JSON.stringify(control));
      const bad = await checkCvPdf(printed([changed]), expected([tool]), {poppler: poppler([changed])});
      assert(!bad.engines.pdfjs.ok && !bad.engines.poppler.ok, `${tool}: both engines must reject ${changed}`);
    }
    assert((await checkCvPdf(printed(['quality, control']), expected(['quality-control']),
      {poppler: poppler(['quality, control'])})).ok, 'ordinary punctuation remains insensitive');
    assert(!(await checkPopplerPdf(new Uint8Array([1]),expected(['Approved content']),
      {poppler:poppler(['Approved content Ω'])})).ok, 'every unapproved letter remains in the inventory');

    // ADV-2: clip-only text and transparent fill/stroke combinations are also invisible.
    for (const mode of [3,7]) {
      const bad = await checkCvPdf(smallPdf([[{text:'Visible Engineer', before:`${mode} Tr`}]]),
        expected(['Visible Engineer']), {poppler: poppler(['Visible Engineer'])});
      assert(!bad.ok && bad.engines.pdfjs.problems.includes('unreadable'));
    }
    for (const [mode, fill, stroke, visible] of [[0,0,1,false], [1,1,0,false], [2,0,0,false],
      [1,0,1,true], [2,0,1,true], [2,1,0,true]] as const) {
      const doc = new jsPDF({unit:'pt',format:[300,300],compress:false});
      doc.setGState(new GState({opacity:fill,'stroke-opacity':stroke}));
      (doc.internal as unknown as {write(s:string):void}).write(`${mode} Tr`);
      doc.setFontSize(12); doc.text('Visible Engineer',25,50);
      const result = await checkCvPdf(new Uint8Array(doc.output('arraybuffer')), expected(['Visible Engineer']),
        {poppler: poppler(['Visible Engineer'])});
      assert.equal(result.ok, visible, `mode=${mode}, fill=${fill}, stroke=${stroke}: ${JSON.stringify(result)}`);
    }
    assert((await checkCvPdf(smallPdf([[{text:'Visible Engineer',before:'q 3 Tr Q'}]]), expected(['Visible Engineer']),
      {poppler:poppler(['Visible Engineer'])})).ok, 'graphics restore restores painting mode');

    // ADV-4/5: another mixed-script wrap and a second page-spanning Arabic clause.
    const mixed = 'أعددت تقارير باستخدام Power BI وExcel';
    const wrapped = ['أعددت تقارير باستخدام Power BI', 'وExcel'];
    assert.deepEqual(matchPdfJsText(textPages([wrapped]), expected([mixed])).missing, []);
    assert((await checkPopplerPdf(new Uint8Array([1]), expected([mixed]), {poppler:poppler([wrapped.join('\n')])})).ok);
    for (const lines of [
      ['أعددت باستخدام Power BI', 'وExcel'], // missing word
      ['أعددت تقارير باستخدام BI Power', 'وExcel'], // swapped Latin words
      ['تقارير أعددت باستخدام Power BI', 'وExcel'], // swapped Arabic words
      ['أعددت تقارير باستخدام Power B', 'وExcel'], // clipped word
    ]) {
      assert.deepEqual(matchPdfJsText(textPages([lines]), expected([mixed])).missing, [mixed]);
      assert(!(await checkPopplerPdf(new Uint8Array([1]), expected([mixed]), {poppler:poppler([lines.join('\n')])})).ok);
    }
    assert.deepEqual(matchPdfJsText(textPages([[...wrapped,'Invented']]), expected([mixed])).extra, ['invented']);
    const spanning = 'راجعت بيانات المخزون السنوية';
    const pages = [['راجعت بيانات'], ['المخزون السنوية']];
    assert.deepEqual(matchPdfJsText(textPages(pages), expected([spanning])).missing, []);
    assert((await checkPopplerPdf(new Uint8Array([1]), expected([spanning]), {poppler:poppler(pages.map(p=>p.join('\n')))})).ok);

    // ADV-6/7: another overlapping phrase set and two content/heading collisions.
    const fields = ['Data Lake','Lake operations','Data'];
    const lines = ['Data','Lake operations','Data Lake'];
    assert((await checkCvPdf(printed(lines), expected(fields), {poppler:poppler([lines.join('\n')])})).ok);
    for (const altered of [lines.slice(1), [...lines,'Invented'], ['Data','Lake operations','Lake Data']])
      assert(!(await checkCvPdf(printed(altered), expected(fields), {poppler:poppler([altered.join('\n')])})).ok);
    const repeats=Array.from({length:20},()=> 'SQL');
    assert.deepEqual(matchPdfJsText(textPages([repeats.slice(1)]),expected(repeats)).missing,['SQL']);
    const short = await checkPopplerPdf(new Uint8Array([1]),expected(repeats),{poppler:poppler([repeats.slice(1).join('\n')])});
    assert.deepEqual(short.missing,['SQL']); assert(!short.ok);
    const titles = ['Projects','Skills','Education'];
    assert((await checkCvPdf(printed(titles), expected(['Skills','Education'], presetLabels('en')),
      {poppler:poppler([titles.join('\n')])})).ok);

    // ADV-8: Arabic URL queries are identifiers too, and stay printable in English.
    const link = makeClause('link-regression','link','https://example.invalid/work?name=ملف','customer_edit',()=>true);
    assert(link); assert.equal(clauseNeedsTranslation(link,'en'),false);
    assert.equal(usableClause(link,'en')?.text,link.text);
    console.log('ADV render class regressions: identifiers, painting, wraps, allocation, labels and neutral contacts passed');
  } finally { log.mock.restore(); }
}
main().catch(error => {console.error(error);process.exitCode=1;});
