// L0: the guard blocks real services in tests, and no Sanad file imports a dashboard AI ladder (S6).
import './sanad-test-guard';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { isLoopbackUrl } from './sanad-test-guard';

const FORBIDDEN = [
  /['"]@\/ai\//, // any Genkit flow / src/ai gateway
  /src\/ai\/gateway/,
  /cv-v2\/ai/,
  /runStructuredWithFallback/,
  /cv-import-from-file/,
  /gateway\/gateway-ai/,
  /brands\/brand-ai/,
];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

async function main() {
  // ── Guard ──
  assert.equal(isLoopbackUrl('http://127.0.0.1:8080/x'), true);
  assert.equal(isLoopbackUrl('https://api.openwebninja.com/jsearch/search-v2'), false);
  await assert.rejects(fetch('https://api.openwebninja.com/jsearch/search-v2'), /L0 guard/);
  await assert.rejects(fetch('https://t.me/s/example'), /L0 guard/);
  assert.equal(process.env.JSEARCH_API_KEY, undefined, 'production keys are removed from test processes');
  console.log('✓ L0 guard: tests can only reach loopback; provider keys are stripped');

  // ── Import boundary ──
  const root = join(process.cwd(), 'src', 'lib', 'sanad');
  const offenders: string[] = [];
  for (const file of walk(root)) {
    const src = readFileSync(file, 'utf8');
    const imports = src.split('\n').filter((l) => /^\s*(import|export)\b.*from\s+['"]|require\(/.test(l));
    for (const line of imports) if (FORBIDDEN.some((re) => re.test(line))) offenders.push(`${relative(process.cwd(), file)}: ${line.trim()}`);
  }
  assert.deepEqual(offenders, [], `Sanad must not import a dashboard AI ladder:\n${offenders.join('\n')}`);
  console.log('✓ import boundary: no Sanad file imports the dashboard AI ladders');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
