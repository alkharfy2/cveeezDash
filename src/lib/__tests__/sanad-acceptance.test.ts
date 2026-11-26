import './sanad-test-guard';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// K5: docs/sanad/ACCEPTANCE.md maps every requirement to a test case that must exist verbatim in the named file.
const doc = readFileSync('docs/sanad/ACCEPTANCE.md', 'utf8');
const rows = doc.split(/\r?\n/).filter(line => /^\| [A-Z]/.test(line) && !/^\| (ID|Round) \|/.test(line));
const ids = new Map<string, number>();
let evidence = 0, manual = 0;
const MANUAL_ALLOWED = new Set(['G14', 'S5', 'S8']);
for (const row of rows) {
  const cells = row.split('|').slice(1, -1).map(c => c.trim());
  assert.equal(cells.length, 4, `four columns: ${row}`);
  const [id, , file, kase] = cells;
  ids.set(id, (ids.get(id) ?? 0) + 1);
  if (file === 'manual') {
    assert(MANUAL_ALLOWED.has(id), `${id}: only G14, S5 (99 week) and S8 (legal) may be manual`);
    assert(kase.length > 20, `${id}: say how the manual item is proven`);
    manual++; continue;
  }
  const fileMatch = /^`(sanad-[a-z0-9-]+\.test\.ts)`$/.exec(file), caseMatch = /^`([^`]+)`$/.exec(kase);
  assert(fileMatch, `${id}: test file must be a backticked sanad-*.test.ts name (${file})`);
  assert(caseMatch, `${id}: case must be backticked text (${kase})`);
  const path = join('src/lib/__tests__', fileMatch[1]);
  assert(existsSync(path), `${id}: ${fileMatch[1]} does not exist`);
  assert(readFileSync(path, 'utf8').includes(caseMatch[1]), `${id}: «${caseMatch[1]}» is not in ${fileMatch[1]}`);
  evidence++;
}
const required = [...Array.from({ length: 10 }, (_, i) => `R${i + 1}`), ...Array.from({ length: 16 }, (_, i) => `G${i + 1}`),
  ...Array.from({ length: 12 }, (_, i) => `S${i + 1}`)];
const missing = required.filter(id => !ids.has(id));
assert.deepEqual(missing, [], `ACCEPTANCE.md has no row for ${missing.join(', ')}`);
// Every manual id still has at least one coded row, except G14 (no transport exists to test).
for (const id of MANUAL_ALLOWED) if (id !== 'G14') assert((ids.get(id) ?? 0) > 1, `${id}: a manual row needs a coded row too`);
console.log(`✓ acceptance matrix: ${required.length} ids covered, ${evidence} evidence rows found verbatim in their tests, ${manual} manual`);
