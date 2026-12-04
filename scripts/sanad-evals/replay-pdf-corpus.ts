/** Offline production replay. No Chromium, provider, network or real Poppler.
 * node --require <in-process TS loader> scripts/sanad-evals/replay-pdf-corpus.ts
 * (or npx tsx scripts/sanad-evals/replay-pdf-corpus.ts when esbuild is available).
 */
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { checkCvPdf } from '../../src/lib/sanad/cv/pdf-gate';
import type { MasterCv } from '../../src/lib/sanad/cv/types';
import type { TailoredSelection } from '../../src/lib/sanad/cv/tailor-code';
import { captureExpectation, replayPoppler, type CapturedCall } from '../../src/lib/__tests__/sanad-cv-pdf-replay-helpers';
import { sanadLog } from '../../src/lib/sanad/redact';

interface Variant { name:string; ok:boolean; problemCodes:string[]; pdfBase64?:string; popplerCalls?:CapturedCall[]; selection?:TailoredSelection }
interface FuzzResult { seed:number; index:number; master?:MasterCv; atMs:number; variants:Variant[] }
interface TwinRow { index:number; twin:{ master:MasterCv; pdfBase64:string; popplerCalls:CapturedCall[]; twinCodes:string[] } }
const count = (codes:string[], counts:Record<string,number>) => codes.forEach(c => {counts[c]=(counts[c]??0)+1;});
async function main() {
  const rows = (await readFile(process.argv[2] ?? '.tmp/fuzz-prod-2026-12-04.jsonl','utf8')).trim().split('\n')
    .flatMap(line => (JSON.parse(line) as {results:FuzzResult[]}).results);
  const twins: TwinRow[] = (await readFile(process.argv[3] ?? '.tmp/twins-prod-2026-12-04.jsonl','utf8')).trim().split('\n').map(line => JSON.parse(line));
  const before:Record<string,number>={}, after:Record<string,number>={}, missingCaptures:string[]=[], results = [];
  const log = sanadLog.warn; sanadLog.warn = () => {};
  try {
    const captures = rows.flatMap(row => row.variants.flatMap(variant => {
      const id = `${row.seed}:${row.index}:${variant.name}`;
      if (!variant.pdfBase64 || !variant.popplerCalls || !variant.selection || !row.master) {
        assert(variant.ok && !variant.problemCodes.length, `Failed variant lacks replay data: ${id}`);
        missingCaptures.push(id); return [];
      }
      return [{id, pdf:variant.pdfBase64, calls:variant.popplerCalls, recorded:variant.problemCodes,
        expectation:captureExpectation(row.master,variant.selection,variant.name,row.atMs), expectedProblems:[] as string[]}];
    }));
    for (const row of twins) {
      const master = row.twin.master;
      const selection = {masterHash:master.hash,masterVersion:master.version,sections:master.sections,lang:master.lang} as TailoredSelection;
      captures.push({id:`twin:${row.index}`,pdf:row.twin.pdfBase64,calls:row.twin.popplerCalls,recorded:row.twin.twinCodes,
        expectation:captureExpectation(master,selection,'master',0),expectedProblems:row.index === 12 ? ['pdfjs:clipped','extra_text'] : []});
    }
    for (const capture of captures) {
      const replay = replayPoppler(capture.calls);
      const result = await checkCvPdf(Buffer.from(capture.pdf,'base64'),capture.expectation,{env:{},poppler:replay.runner});
      assert.equal(replay.seen.size,capture.calls.length, `${capture.id}: all calls must replay`);
      count(capture.recorded,before); count(result.problems,after);
      results.push({id:capture.id,ok:result.ok,problems:result.problems});
      assert.deepEqual([...result.problems].sort(),[...capture.expectedProblems].sort(),`${capture.id}: ${JSON.stringify(result)}`);
      if (results.length % 40 === 0) console.log(`Production PDF replay: ${results.length}/${captures.length}`);
    }
    const report = {declaredVariants:rows.reduce((sum,row)=>sum+row.variants.length,0),replayed:results.length,
      passed:results.filter(r=>r.ok).length,provenDefective:results.filter(r=>!r.ok).length,
      omittedSuccessfulCaptures:missingCaptures.length,before,after,missingCaptures,results};
    await writeFile('.tmp/pdf-corpus-replay-report.json',JSON.stringify(report,null,2));
    console.log(JSON.stringify({...report,missingCaptures:undefined,results:undefined}));
  } finally {sanadLog.warn=log;}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
