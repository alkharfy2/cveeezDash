import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name)) : /\.(tsx?|jsx?)$/.test(entry.name) ? [join(dir, entry.name)] : []);
}
const targets = [...files('src/components/ds'), ...['kpi', 'kpi/statement', 'orders', 'pr'].map(route => 'src/app/dashboard/' + route + '/page.tsx')];
const forbidden = /(?:\b(?:ml|mr|pl|pr)-[\w[\]]+|\btext-(?:left|right)\b|\bbg-white\b|\btext-gray-[\w/]+|\bbg-(?:emerald|teal)-[\w/]+|#[0-9a-fA-F]{3,8}\b)/;
for (const file of targets) {
  const source = readFileSync(file, 'utf8');
  assert.equal(forbidden.test(source), false, file + ': forbidden design-system style');
}
console.log('✓ DS guard: ' + targets.length + ' files; scope limited to DS and four pilot pages');
