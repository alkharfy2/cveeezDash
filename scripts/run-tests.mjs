// Runs every standalone suite under src/lib/__tests__ (each is a plain `npx tsx <file>`
// script that exits non-zero on failure) and fails as a whole if any one fails.
//
//   npm test              → all suites
//   npm test -- ownership → only suites whose filename contains "ownership"
import { readdirSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { join, relative, resolve } from 'node:path';
import { createRequire } from 'node:module';

const dir = resolve(process.env.TEST_SUITES_DIR || join(process.cwd(), 'src', 'lib', '__tests__'));
// An override is its own discovery boundary (used by runner fixtures). Otherwise
// inspect all of src so suites outside the canonical directory cannot be missed.
const discoveryRoot = process.env.TEST_SUITES_DIR ? dir : join(process.cwd(), 'src');
const misplaced = [];
function checkDiscovery(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      // Intentional test inputs are not standalone suites.
      if (entry.name !== 'fixtures' && entry.name !== '__fixtures__') checkDiscovery(path);
    } else if (entry.isFile() && entry.name.endsWith('.test.ts') && directory !== dir) {
      misplaced.push(relative(discoveryRoot, path));
    }
  }
}
checkDiscovery(discoveryRoot);
if (misplaced.length) {
  console.error(`test discovery failed: suites must be direct children of ${dir}:\n${misplaced.sort().join('\n')}`);
  process.exit(1);
}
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
  const emulator = file.includes('sanad-emu-');
  const configured = Number(emulator ? process.env.TEST_EMU_SUITE_TIMEOUT_MS : process.env.TEST_SUITE_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(configured) && configured > 0 && configured <= 2 ** 31 - 1
    ? configured : (emulator ? 90 : 10) * 60 * 1000;
  let timedOut = false;
  const passed = await new Promise((resolve) => {
    // Inherit stdio so each suite's own ✓/✗ lines stay visible. POSIX suites get
    // their own process group so the timeout also terminates their descendants.
    const child = spawn(process.execPath, [tsxCli, join(dir, file)], {
      stdio: 'inherit', detached: process.platform !== 'win32',
    });
    const timer = setTimeout(() => {
      timedOut = true;
      console.log(`TIMEOUT ${file} (${timeoutMs / 1000}s)`);
      if (child.pid) {
        if (process.platform === 'win32') {
          spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000 });
        } else {
          try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
            if (error.code !== 'ESRCH') throw error;
          }
        }
      }
    }, timeoutMs);
    child.once('error', (error) => {
      console.error(error);
      clearTimeout(timer);
      resolve(false);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve(!timedOut && code === 0);
    });
  });
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${file}  (${secs}s)\n`);
  if (!passed) failed.push(file);
}

console.log(`${suites.length - failed.length}/${suites.length} suites passed`);
if (failed.length) {
  console.log('failed: ' + failed.join(', '));
  process.exit(1);
}
