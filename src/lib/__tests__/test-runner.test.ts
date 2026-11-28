import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Keep fixtures isolated, including spaces and Arabic characters in their path.
const runner = join(process.cwd(), 'scripts', 'run-tests.mjs');
const dir = mkdtempSync(join(process.cwd(), 'src', 'lib', '__tests__', 'fixtures', 'runner مؤقت-'));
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
    result = spawnSync(process.execPath, [runner], {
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

  const nested = join(dir, 'nested');
  mkdirSync(nested);
  writeFileSync(join(nested, 'misplaced.test.ts'), 'throw new Error("must not execute");\n');
  const discovery = spawnSync(process.execPath, [runner, 'a-passing'], {
    env: { ...process.env, TEST_SUITES_DIR: dir },
    encoding: 'utf8', timeout: 20000,
  });
  assert.ifError(discovery.error);
  assert.equal(discovery.status, 1, discovery.stderr);
  assert.match(discovery.stderr, /test discovery failed/);
  assert.ok(discovery.stderr.includes(join('nested', 'misplaced.test.ts')));
  assert.doesNotMatch(discovery.stdout, /fixture passed|PASS|TIMEOUT/);
  console.log('✓ runner rejects nested suites before execution even when a filter excludes them');

  // Exercise default src-wide discovery without inspecting the real workspace.
  const suitesDir = join(dir, 'src', 'lib', '__tests__');
  mkdirSync(suitesDir, { recursive: true });
  writeFileSync(join(suitesDir, 'passing.test.ts'), 'console.log("canonical fixture passed");\n');
  const outside = join(dir, 'src', 'feature');
  mkdirSync(outside);
  writeFileSync(join(outside, 'outside.test.ts'), 'throw new Error("must not execute");\n');
  const defaultEnv = { ...process.env };
  delete defaultEnv.TEST_SUITES_DIR;
  const misplaced = spawnSync(process.execPath, [runner], {
    cwd: dir, env: defaultEnv, encoding: 'utf8', timeout: 20000,
  });
  assert.ifError(misplaced.error);
  assert.equal(misplaced.status, 1, misplaced.stderr);
  assert.match(misplaced.stderr, /test discovery failed/);
  assert.ok(misplaced.stderr.includes(join('feature', 'outside.test.ts')));
  console.log('✓ runner rejects suites outside the canonical directory across src');

  for (const fixtureName of ['fixtures', '__fixtures__']) {
    const fixtures = join(suitesDir, fixtureName, 'nested');
    mkdirSync(fixtures, { recursive: true });
    writeFileSync(join(fixtures, 'intentional.test.ts'), 'throw new Error("fixture must not execute");\n');
  }
  const isolated = spawnSync(process.execPath, [runner], {
    cwd: dir, env: { ...process.env, TEST_SUITES_DIR: suitesDir },
    encoding: 'utf8', timeout: 20000,
  });
  assert.ifError(isolated.error);
  assert.equal(isolated.status, 0, isolated.stdout + isolated.stderr);
  assert.match(isolated.stdout, /PASS  passing\.test\.ts/);
  assert.match(isolated.stdout, /1\/1 suites passed/);
  console.log('✓ runner honors TEST_SUITES_DIR and exempts intentional fixture directories');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
