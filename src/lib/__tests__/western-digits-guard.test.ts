// Run: npx tsx src/lib/__tests__/western-digits-guard.test.ts
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

// Only date call sites may be exempted. Each entry must contain the repository
// path and the exact source line, including indentation. No no-argument Date
// calls currently exist, so the allow-list is intentionally empty.
const dateAllowList: ReadonlyArray<{ file: string; line: string }> = [];

const root = resolve(__dirname, '../../..');
const violations: string[] = [];
const arabicDigitDates: string[] = [];
const usedAllowListEntries = new Set<number>();
let scanned = 0;

function scan(directory: string): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      scan(fullPath);
    } else if (entry.isFile() && entry.name.endsWith('.tsx')) {
      scanned++;
      const file = relative(root, fullPath).split(sep).join('/');
      const source = readFileSync(fullPath, 'utf8');
      // Dates/times: 'ar'/'ar-EG' alone print Arabic-Indic digits; 'ar-EG-u-nu-latn' keeps Arabic words, Western digits.
      for (const match of source.matchAll(/(?:toLocaleTimeString|toLocaleDateString|toLocaleString|DateTimeFormat)\(\s*'ar(?:-EG)?'/g)) {
        arabicDigitDates.push(`${file}:${source.slice(0, match.index!).split('\n').length}`);
      }
      for (const match of source.matchAll(/\.\s*toLocaleString\s*\(\s*\)/g)) {
        const offset = match.index!;
        const lineStart = source.lastIndexOf('\n', offset) + 1;
        const nextNewline = source.indexOf('\n', offset);
        const line = source.slice(lineStart, nextNewline === -1 ? source.length : nextNewline).replace(/\r$/, '');
        const allowed = dateAllowList.findIndex(entry => entry.file === file && entry.line === line);
        if (allowed !== -1) {
          usedAllowListEntries.add(allowed);
        } else {
          const lineNumber = source.slice(0, offset).split('\n').length;
          violations.push(`${file}:${lineNumber}: ${line}`);
        }
      }
    }
  }
}

scan(join(root, 'src/app'));
scan(join(root, 'src/components'));

assert.ok(scanned > 0, 'The Western digits guard must scan TSX files.');
assert.deepEqual(violations, [], `Locale-dependent toLocaleString() calls:\n${violations.join('\n')}`);
assert.equal(usedAllowListEntries.size, dateAllowList.length, 'Remove stale date allow-list entries.');
assert.deepEqual(arabicDigitDates, [], `Arabic-digit date/time formatting (use 'ar-EG-u-nu-latn'):\n${arabicDigitDates.join('\n')}`);
console.log(`✓ Western digits guard: ${scanned} TSX files checked.`);
