import './sanad-test-guard';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { mock } from 'node:test';
import { checkCvPdf } from '../sanad/cv/pdf-gate';
import { replayPoppler, type FuzzCapture } from './sanad-cv-pdf-replay-helpers';
import { sanadLog } from '../sanad/redact';

async function main() {
  const root=join(process.cwd(),'src/lib/__tests__/fixtures/sanad/pdf-gate/fuzz');
  const names=(await readdir(root)).filter(f=>f.endsWith('.json')).sort();
  assert(names.length <= 20 && names.length >= 2);
  const log=mock.method(sanadLog,'warn',()=>{});
  try {
    for (const name of names) {
      const capture:FuzzCapture=JSON.parse(await readFile(join(root,name),'utf8'));
      const pdf=await readFile(join(root,name.replace(/\.json$/u,'.pdf')));
      const replay=replayPoppler(capture.calls);
      const result=await checkCvPdf(pdf,capture.expectation,{env:{},poppler:replay.runner});
      assert.equal(replay.seen.size,capture.calls.length);
      assert.deepEqual([...result.problems].sort(),[...capture.expectedProblems].sort(),`${capture.id}: ${JSON.stringify(result)}`);
      assert.equal(result.ok,!capture.expectedProblems.length);
      console.log(`Fuzz capture ${capture.id}: ${result.ok ? 'passed' : 'genuine clipped/extra ink rejected'}`);
    }
    // Keep real independent pdf.js proof while damaging ONLY the other engine's
    // capture. Bidi recovery must never hide changed tools, years or word order.
    const mutations = [
      ['seed-1-case-0-master','++C','#C'],
      ['seed-1-case-2-master',')KPI( ,)AR( ,)AP',')KPI( ,)AP( ,)AR'],
      ['seed-1-case-3-master','٣( ٢٠٢٤ - ٢٠٢١','٣( ٢٠٢٥ - ٢٠٢١'],
      ['seed-1-case-11-master','Excel SQL C++ Power BI .NET','SQL Excel C++ Power BI .NET'],
      ['seed-1-case-12-master','Excel SQL C++ Power BI .NET','Excel C++ Power BI .NET'],
      ['seed-2-case-16-master','2021 2024','2021 2042'],
      ['seed-3-case-9-tailored','\f',' Invented\f'],
    ];
    for (const [name,before,after] of mutations) {
      const capture:FuzzCapture=JSON.parse(await readFile(join(root,`${name}.json`),'utf8'));
      const calls=capture.calls.map(call=>call.args[0] === '-enc' ? {...call,stdout:call.stdout.replace(before,after)} : call);
      assert.notDeepEqual(calls,capture.calls,`mutation must apply: ${name}/${before}`);
      const pdf=await readFile(join(root,`${name}.pdf`));
      const result=await checkCvPdf(pdf,capture.expectation,{env:{},poppler:replayPoppler(calls).runner});
      assert(result.engines.pdfjs.ok, 'the independent original PDF must still pass');
      assert(!result.ok && !result.engines.poppler.ok,`corrupted capture accepted: ${name}/${before}`);
    }
    console.log('Fuzz replay: 7 corrupted captures rejected with unchanged independent pdf.js proof');
  } finally {log.mock.restore();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
