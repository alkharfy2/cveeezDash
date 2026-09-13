// Runs every standalone suite under src/lib/__tests__ (each is a plain `npx tsx <file>`
// script that exits non-zero on failure) and fails as a whole if any one fails.
//
//   npm test              → all suites
//   npm test -- ownership → only suites whose filename contains "ownership"
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const dir = join(process.cwd(), 'src', 'lib', '__tests__');
// Resolve tsx's CLI once and run it with node directly — no shell, so paths with spaces or
// Arabic characters (this repo lives under D:\نهائي\) are passed through untouched.
const tsxCli = createRequire(import.meta.url).resolve('tsx/cli');
const filter = process.argv[2] ?? '';
const suites = readdirSync(dir).filter((f) => f.endsWith('.test.ts') && f.includes(filter)).sort();

if (suites.length === 0) {
  console.error(`no suites match "${filter}"`);
  process.exit(1);
}

const failed = [];
for (const file of suites) {
  const started = Date.now();
  // Inherit stdio so each suite's own ✓/✗ lines stay visible.
  const r = spawnSync(process.execPath, [tsxCli, join(dir, file)], { stdio: 'inherit' });
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`${r.status === 0 ? 'PASS' : 'FAIL'}  ${file}  (${secs}s)\n`);
  if (r.status !== 0) failed.push(file);
}

console.log(`${suites.length - failed.length}/${suites.length} suites passed`);
if (failed.length) {
  console.log('failed: ' + failed.join(', '));
  process.exit(1);
}
