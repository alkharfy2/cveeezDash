import './sanad-test-guard';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// K5: docs/sanad/ACCEPTANCE.md maps every requirement to a test case that must exist verbatim in the named file.
const MANUAL_ALLOWED = new Set(['G14', 'S5', 'S8']);
const required = [...Array.from({ length: 10 }, (_, i) => `R${i + 1}`), ...Array.from({ length: 16 }, (_, i) => `G${i + 1}`),
  ...Array.from({ length: 12 }, (_, i) => `S${i + 1}`)];
function validateMatrix(doc: string, requiredIds = required) {
  const rows = doc.split(/\r?\n/).filter(line => /^\| [A-Z]/.test(line) && !/^\| (ID|Round) \|/.test(line));
  const ids = new Map<string, { coded: number; manual: number }>();
  let evidence = 0, manual = 0;
  for (const row of rows) {
    const cells = row.split('|').slice(1, -1).map(c => c.trim());
    assert.equal(cells.length, 4, `four columns: ${row}`);
    const [id, , file, kase] = cells;
    const counts = ids.get(id) ?? { coded: 0, manual: 0 };
    ids.set(id, counts);
    if (file === 'manual') {
      assert(MANUAL_ALLOWED.has(id), `${id}: only G14, S5 (99 week) and S8 (legal) may be manual`);
      assert(kase.length >= 20 && kase.includes(' '), `${id}: say how the manual item is proven`);
      counts.manual++;
      manual++; continue;
    }
    const fileMatch = /^`(sanad-[a-z0-9-]+\.test\.ts)`$/.exec(file), caseMatch = /^`([^`]+)`$/.exec(kase);
    assert(fileMatch, `${id}: test file must be a backticked sanad-*.test.ts name (${file})`);
    assert(caseMatch, `${id}: case must be backticked text (${kase})`);
    assert(caseMatch[1].length >= 20 && caseMatch[1].includes(' '), `${id}: case must be at least 20 characters and contain a space`);
    const path = join('src/lib/__tests__', fileMatch[1]);
    assert(existsSync(path), `${id}: ${fileMatch[1]} does not exist`);
    assert(readFileSync(path, 'utf8').includes(caseMatch[1]), `${id}: «${caseMatch[1]}» is not in ${fileMatch[1]}`);
    counts.coded++; evidence++;
  }
  const missing = requiredIds.filter(id => !ids.has(id));
  assert.deepEqual(missing, [], `ACCEPTANCE.md has no row for ${missing.join(', ')}`);
  // Every manual id still has at least one coded row, except G14 (no transport exists to test).
  for (const id of ['S5', 'S8']) if (requiredIds.includes(id) || ids.has(id)) assert((ids.get(id)?.coded ?? 0) >= 1, `${id}: a manual row needs a coded row too`);
  return { evidence, manual };
}

const regressionCase = 'acceptance refuses trivial tokens and manual-only safety evidence';
const codedRow = (id: string, kase: string) => `| ${id} | fixture | \`sanad-acceptance.test.ts\` | \`${kase}\` |`;
for (const kase of ['import', 'short token', '12345678 1234567890', 'a'.repeat(25)]) {
  assert.throws(() => validateMatrix(codedRow('S5', kase), ['S5']), /at least 20 characters and contain a space/);
}
assert.deepEqual(validateMatrix(codedRow('S5', '123456789 1234567890'), ['S5']), { evidence: 1, manual: 0 });
for (const id of ['S5', 'S8']) {
  const manualRow = `| ${id} | fixture | manual | Owner checks the evidence during dogfood. |`;
  assert.throws(() => validateMatrix(`${manualRow}\n${manualRow}`, [id]), /a manual row needs a coded row too/);
  assert.deepEqual(validateMatrix(`${codedRow(id, regressionCase)}\n${manualRow}`, [id]), { evidence: 1, manual: 1 });
}
console.log(`✓ ${regressionCase}`);

const { evidence, manual } = validateMatrix(readFileSync('docs/sanad/ACCEPTANCE.md', 'utf8'));
console.log(`✓ acceptance matrix: ${required.length} ids covered, ${evidence} evidence rows found verbatim in their tests, ${manual} manual`);
