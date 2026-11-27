import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Keep fixtures isolated, including spaces and Arabic characters in their path.
const dir = mkdtempSync(join(process.cwd(), 'src', 'lib', '__tests__', 'runner مؤقت-'));
const outputPath = join(dir, 'output.log');
try {
  writeFileSync(join(dir, 'a-passing.test.ts'), 'console.log("fixture passed");\n');
  writeFileSync(join(dir, 'b-hanging.test.ts'), 'setInterval(() => {}, 1000);\n');
  // A file keeps the outer watchdog bounded even if a broken runner leaves a
  // descendant alive holding inherited output pipes open.
  const outputFd = openSync(outputPath, 'w');
  const started = Date.now();
  let result;
  try {
    result = spawnSync(process.execPath, [join(process.cwd(), 'scripts', 'run-tests.mjs')], {
      env: { ...process.env, TEST_SUITES_DIR: dir, TEST_SUITE_TIMEOUT_MS: '3000' },
      stdio: ['ignore', outputFd, outputFd],
      timeout: 20000,
      killSignal: 'SIGKILL',
    });
  } finally {
    closeSync(outputFd);
  }
  const elapsed = Date.now() - started;
  const output = readFileSync(outputPath, 'utf8');
  assert.ifError(result.error);
  assert.ok(elapsed < 15000, `runner should finish well under 30s; took ${elapsed}ms`);
  assert.equal(result.status, 1, output);
  assert.match(output, /PASS  a-passing\.test\.ts/);
  assert.match(output, /TIMEOUT b-hanging\.test\.ts \(3s\)/);
  assert.match(output, /FAIL  b-hanging\.test\.ts/);
  assert.match(output, /1\/2 suites passed/);
  assert.match(output, /failed: b-hanging\.test\.ts/);
  console.log('✓ runner times out the hanging suite, reports its filename, and exits non-zero within 15s');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
