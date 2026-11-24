import { readFileSync } from 'node:fs';
import * as parserModule from '../../src/lib/sanad/jobs/parse.js';
import type { SanadJobParsed } from '../../src/lib/sanad/jobs/schema.js';
import type { SanadLlmProvider } from '../../src/lib/sanad/llm/types.js';
import * as briefModule from '../../src/lib/sanad/cv/job-brief.js';
import * as verbatimModule from '../../src/lib/sanad/cv/verbatim.js';
import * as roleModule from '../../src/lib/sanad/jobs/roles.js';
import { appModule, isMain, runEvaluation, type EvalRuntime } from './runner.mjs';
const { parseJobPost } = appModule(parserModule), { checkedInstructions } = appModule(briefModule);
const { normalizeVerbatim } = appModule(verbatimModule), { classifyRole } = appModule(roleModule);

export const FIELDS = ['language', 'subjectInstruction', 'requestedFields', 'applyEmail', 'employer', 'confidential', 'role'] as const;
type Fields = Pick<SanadJobParsed, typeof FIELDS[number]>;
export interface AnnotatedPost { id: string; source: string; rawText: string; expected: Fields }
export function loadPosts(): AnnotatedPost[] { return JSON.parse(readFileSync(new URL('./data/posts.json', import.meta.url), 'utf8')) as AnnotatedPost[]; }
function equivalent(field: typeof FIELDS[number], actual: Fields[typeof FIELDS[number]], expected: Fields[typeof FIELDS[number]]) {
  // Recipients must match exactly; punctuation in a local part changes the destination.
  if (field === 'applyEmail') return actual === expected;
  if (field === 'requestedFields') {
    const canonical = (value: typeof actual) => JSON.stringify((value as Fields['requestedFields']).map(f => ({
      kind: f.kind, label: normalizeVerbatim(f.label), value: f.value,
    })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
    return canonical(actual) === canonical(expected);
  }
  if (field === 'role' && typeof actual === 'string' && typeof expected === 'string') {
    const a = classifyRole(actual), e = classifyRole(expected);
    if (a && e) return a === e;
  }
  if (typeof actual === 'string' && typeof expected === 'string') return normalizeVerbatim(actual) === normalizeVerbatim(expected);
  return actual === expected;
}
export function scoreParser(rows: { matches: Record<typeof FIELDS[number], boolean> }[]) {
  const accuracy = Object.fromEntries(FIELDS.map(field => [field, rows.length ? rows.filter(r => r.matches[field]).length / rows.length : 0])) as Record<typeof FIELDS[number], number>;
  return { total: rows.length, accuracy, targets: { critical: .95, applyEmail: 1 },
    passed: rows.length > 0 && ['language', 'subjectInstruction', 'requestedFields', 'confidential'].every(f => accuracy[f as keyof typeof accuracy] >= .95) && accuracy.applyEmail === 1 };
}
export async function evaluateParser(providers: readonly SanadLlmProvider[], posts: AnnotatedPost[] = loadPosts()) {
  const rows = [];
  for (const post of posts) {
    const result = await parseJobPost({ rawText: post.rawText, providers });
    const flags = new Set<Parameters<typeof checkedInstructions>[2] extends Set<infer T> ? T : never>();
    const actual: Fields | null = result.parsed ? { ...result.parsed, ...checkedInstructions(result.parsed, post.rawText, flags) } : null;
    const matches = Object.fromEntries(FIELDS.map(field => [field, actual !== null && equivalent(field, actual[field], post.expected[field])])) as Record<typeof FIELDS[number], boolean>;
    rows.push({ id: post.id, source: post.source, actual, expected: post.expected, matches, flags: [...result.flags, ...flags], usage: result.usage });
  }
  const summary = scoreParser(rows);
  return { passed: summary.passed, summary, rows };
}
export const main = (argv: string[] = process.argv.slice(2), runtime?: EvalRuntime) => runEvaluation('parser-eval', argv, evaluateParser, runtime);
if (isMain(import.meta.url)) process.exitCode = await main();
