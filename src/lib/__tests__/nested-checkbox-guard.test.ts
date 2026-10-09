import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : entry.name.endsWith('.tsx') ? [path] : [];
  });
}

function main() {
  const problems: string[] = [];
  // Keep quoted attributes and arrow functions inside the opening JSX element.
  const checkboxElement = /<Checkbox\b(?:[^>"'{}]|"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})*>/g;
  for (const file of walk(join(process.cwd(), 'src'))) {
    const source = readFileSync(file, 'utf8');
    if ([...source.matchAll(checkboxElement)].some(([element]) => /\bpointer-events-none\b/.test(element))) {
      problems.push(relative(process.cwd(), file).split(sep).join('/'));
    }
  }
  assert.deepEqual(problems, [], `Checkbox indicators must be visual spans instead of Radix controls:\n${problems.join('\n')}`);
  console.log('  ✓ no Checkbox JSX element uses pointer-events-none');
}

main();
