import './sanad-test-guard';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NOT_COLLECTIONS, SANAD_DATA_INVENTORY } from '../sanad/safety/data-inventory';

// K4: every sanad_* collection the app code touches has a deletion rule. Tests are excluded (they seed fixtures).
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : walk(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}
const found = new Set<string>();
const patterns = [/collection\(\s*['`](sanad_[a-z0-9_]+)['`]/g, /doc\(\s*['`](sanad_[a-z0-9_]+)\//g,
  /(?:=|:)\s*['`](sanad_[a-z0-9_]+)['`]/g];
for (const file of walk('src')) {
  const text = readFileSync(file, 'utf8');
  for (const pattern of patterns) for (const m of text.matchAll(pattern)) found.add(m[1]);
}
// `*_failed` and `error: 'sanad_off'`-style strings are API error codes, not collections.
const errorCode = (name: string) => /_failed$/.test(name);
const unlisted = [...found].filter(name => !SANAD_DATA_INVENTORY[name] && !NOT_COLLECTIONS.includes(name) && !errorCode(name)).sort();
assert.deepEqual(unlisted, [], `add these collections to src/lib/sanad/safety/data-inventory.ts with a deletion rule: ${unlisted.join(', ')}`);
for (const [name, entry] of Object.entries(SANAD_DATA_INVENTORY)) {
  assert(entry.note.trim(), `${name}: explain what it holds`);
  if (entry.rule === 'scrubbed') assert(entry.scrubbed?.length, `${name}: list the fields that are emptied`);
}
const doc = readFileSync('docs/sanad/DATA_INVENTORY.md', 'utf8');
for (const name of Object.keys(SANAD_DATA_INVENTORY)) assert(doc.includes(`\`${name}\``), `DATA_INVENTORY.md must mention ${name}`);
console.log(`✓ ${found.size} sanad_* names in code: every collection has a deletion rule and is documented`);
