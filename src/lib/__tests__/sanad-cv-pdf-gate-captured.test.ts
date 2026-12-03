import './sanad-test-guard';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkCvPdf, type PdfExpectation, type PopplerRunner } from '../sanad/cv/pdf-gate';

interface CapturedCall { file: string; args: string[]; stdout: string; stderr: string }
const fixtures = join(process.cwd(), 'src/lib/__tests__/fixtures/sanad/pdf-gate');

/** Replay the exact command and arguments, substituting only the temporary PDF path. */
function replay(calls: CapturedCall[]) {
  const seen = new Set<number>();
  const runner: PopplerRunner = async (file, args) => {
    const normalized = args.map((arg, i) => (file === 'pdfinfo' && i === 0)
      || (file === 'pdftotext' && args[0] === '-enc' && i === 2) ? '<pdf>' : arg);
    const index = calls.findIndex(call => call.file === file && JSON.stringify(call.args) === JSON.stringify(normalized));
    assert(index >= 0, `Uncaptured Poppler invocation: ${file} ${JSON.stringify(normalized)}`);
    assert(!seen.has(index), 'Poppler call unexpectedly repeated');
    seen.add(index);
    return { stdout: calls[index].stdout, stderr: calls[index].stderr };
  };
  return { runner, seen };
}

async function main() {
  for (const name of ['regression', 'mixed']) {
    const pdf = await readFile(join(fixtures, `${name}.pdf`));
    const expectation: PdfExpectation = JSON.parse(await readFile(join(fixtures, `${name}-expectation.json`), 'utf8'));
    const calls: CapturedCall[] = JSON.parse(await readFile(join(fixtures, `${name}-poppler-calls.json`), 'utf8'));
    const { runner, seen } = replay(calls);
    const result = await checkCvPdf(pdf, expectation, { poppler: runner, env: {} });
    assert(result.ok, `${name}: ${JSON.stringify(result)}`);
    assert.equal(seen.size, calls.length, 'Every captured Poppler invocation must be replayed');
    assert(result.engines.pdfjs.ok && result.engines.poppler.ok);
    console.log(`Captured ${name}: real pdf.js + replay Poppler passed`);
    if (name === 'regression') {
      // Keep the real, fully passing pdf.js proof while corrupting only Poppler's
      // recorded duration. Controls, punctuation and surrounding lines stay real.
      for (const [before, after] of [
        ['75( 2017', '75( 2071'], // altered whole year
        ['75( 2017', '75('], // missing year
        ['75( 2017', '75(\r\n2017'], // cannot assemble the numeric swap across lines
        ['ساعة تدريبية', 'تدريبية ساعة'], // swapped words
        ['ساعة تدريبية', 'ساعة'], // missing word
        ['١١', '١٢'], // glued value is fixed, not a permutable number
      ]) {
        const damaged = calls.map(call => call.args[0] === '-enc'
          ? { ...call, stdout: call.stdout.replace(before, after) } : call);
        assert.notEqual(damaged.find(call => call.args[0] === '-enc')?.stdout,
          calls.find(call => call.args[0] === '-enc')?.stdout, `Mutation must apply: ${before}`);
        const bad = await checkCvPdf(pdf, expectation, { poppler: replay(damaged).runner, env: {} });
        assert(bad.engines.pdfjs.ok, 'Real independent proof must still pass');
        assert(!bad.ok && !bad.engines.poppler.ok, `Damaged capture accepted: ${before} -> ${after}`);
      }
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
