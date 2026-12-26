/**
 * Runs an evaluation inside the live container, where the provider keys and the budget ledger already are: no key is ever copied to this machine.
 *   SANAD_EVAL_SSH="-i ~/.ssh/key user@host" npx tsx scripts/sanad-evals/on-server.mts --live --provider anthropic
 * `--eval read-turn` runs the reader's exam instead of the sales answers'.
 * SANAD_EVAL_DOCKER adds options to `docker exec`, such as --env-file for a key the running container has not picked up yet.
 * The code sent is the code in this working copy, not what is deployed. The live app is not touched; it is one more short process beside it.
 */
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { isMain } from './runner.mjs';
import * as readTurn from './read-turn-eval.mjs';
import * as salesAnswer from './sales-answer-eval.mjs';

const EVALS = {
  'sales-answer': { run: 'evaluateSalesAnswers', cases: () => salesAnswer.loadCases(), fingerprint: () => salesAnswer.promptFingerprint(), save: salesAnswer.saveReceipt },
  'read-turn': { run: 'evaluate', cases: () => readTurn.loadCases(), fingerprint: () => readTurn.promptFingerprint(), save: readTurn.saveReceipt },
} as const;
type EvalName = keyof typeof EVALS;

const MARK = '@@sanad-eval@@', here = dirname(fileURLToPath(import.meta.url));
async function bundle(name: EvalName, argv: string[]): Promise<string> {
  const { run, cases } = EVALS[name];
  const { outputFiles } = await build({ bundle: true, write: false, platform: 'node', target: 'node22', format: 'esm', logLevel: 'error', external: ['firebase-admin', 'firebase-admin/*'],
    tsconfig: join(here, '../../tsconfig.json'), banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(process.cwd() + '/index.js');" },
    stdin: { resolveDir: here, loader: 'ts', sourcefile: 'entry.mts', contents: `
      import { runEvaluation } from './runner.mjs';
      import { ${run} as evaluate } from './${name}-eval.mjs';
      const cases = ${JSON.stringify(cases())};
      runEvaluation('${name}-eval', ${JSON.stringify(argv)}, providers => evaluate(providers, cases, ${JSON.stringify(argv)}), {
        write: async (_name, report) => { console.log('${MARK}' + JSON.stringify(report)); },
      }).then(code => process.exit(code));` } });
  return outputFiles[0].text;
}
export async function main(argv = process.argv.slice(2)): Promise<number> {
  const ssh = process.env.SANAD_EVAL_SSH?.trim().split(/\s+/).map(part => part.replace(/^~(?=\/)/, homedir()));
  if (!argv.includes('--live') || !ssh?.length) { console.log('Refused: needs --live and SANAD_EVAL_SSH (ssh options and user@host).'); return 2; }
  const name = argv.includes('--eval') ? argv[argv.indexOf('--eval') + 1] : 'sales-answer';
  if (!Object.hasOwn(EVALS, name)) { console.log(`Refused: no eval called ${name}.`); return 2; }
  const exam = EVALS[name as EvalName], code = await bundle(name as EvalName, argv);
  // Whichever slot serves now; no CPU race with it. No file is written inside the container.
  const remote = 'c=$(docker ps --format "{{.Names}}" | grep "^cveeez-dash-" | head -1) && docker exec -i ' + (process.env.SANAD_EVAL_DOCKER ?? '')
    + ' "$c" nice -n 10 node --max-old-space-size=256 --input-type=module -';
  const output = await new Promise<{ out: string; status: number | null }>((resolve, reject) => {
    const child = spawn('ssh', [...ssh, remote], { stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { out += chunk; });
    child.on('error', reject).on('close', status => resolve({ out, status }));
    child.stdin.end(code);
  });
  const line = output.out.split('\n').find(l => l.startsWith(MARK));
  console.log(output.out.split('\n').filter(l => !l.startsWith(MARK)).join('\n').trim());
  if (!line) { console.log('No report came back. A deploy replaces the container and stops the run: check that none is going and run again.'); return output.status || 1; }
  const report = JSON.parse(line.slice(MARK.length)), dir = join(process.cwd(), '.tmp', 'sanad-evals');
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${name}-${report.summary.provider}-${report.at.replace(/[:.]/g, '-')}.json`);
  await writeFile(path, JSON.stringify(report, null, 2), 'utf8');
  console.log(`Results: ${path}`);
  for (const row of report.rows) if (row.verdict !== 'ok') console.log(`${row.verdict} ${row.id}${row.why ? ` (${row.why})` : ''}: ${row.q} => ${row.raw ?? row.text}`);
  if (!report.receipt) { console.log(report.passed ? 'No receipt: only some of the questions were asked.' : 'No receipt: the run did not pass.'); return report.passed ? 0 : 1; }
  if (report.receipt.promptHash !== (await exam.fingerprint()).promptHash) { console.log('No receipt: the prompt changed here while the run was going.'); return 1; }
  exam.save(report.summary.provider, report.receipt);
  console.log('Receipt saved.');
  return 0;
}
if (isMain(import.meta.url)) void main().then(code => { process.exitCode = code; });
