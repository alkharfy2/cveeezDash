import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ALLOWED: Record<string, string> = {
  'src/lib/escalation-service.ts': 'Writes escalation documents, not conversation ownership',
  'src/lib/mcp/read-tools.ts': 'Read results and Zod query schemas',
  'src/lib/mcp/registry.ts': 'Collection schema descriptions',
  'src/lib/types/whatsapp.ts': 'Conversation type declarations',
  'src/lib/whatsapp/analytics.ts': 'Analytics read projections',
  'src/lib/night-sale.ts': 'Reads the current owner to attribute a sale; no conversation assignment write',
  'src/lib/quality/review-summary.ts': 'Quality review reads and normalizes the current owner',
};
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== '__tests__' && name !== 'node_modules') walk(path, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) out.push(path);
  }
  return out;
}
const problems: string[] = [];
for (const file of walk(join(process.cwd(), 'src'))) {
  const source = readFileSync(file, 'utf8');
  const rel = relative(process.cwd(), file).split(sep).join('/');
  const hits = source.split('\n').flatMap((line, i) => {
    const text = line.trimStart();
    if (text.startsWith('//') || text.startsWith('*')) return [];
    if (!/\bassignedModerator\s*:\s*\S|\.assignedModerator\s*=(?!=)\s*\S/.test(line)) return [];
    if (/assignedModerator\s*:\s*z\.|assignedModerator\s*:\s*string\s*[;|]/.test(line)) return [];
    return [rel + ':' + (i + 1)];
  });
  if (hits.length && !ALLOWED[rel] && !/\b(assignmentLogFields|moderatorAssignmentFields|aiAssignmentFields|assignConversation)\(/.test(source)) {
    problems.push(hits.join(', '));
  }
}
assert.deepEqual(problems, [], 'Assignment writes must append historical ownership evidence');
console.log('  ✓ every assignment writer uses an assignment log helper');
