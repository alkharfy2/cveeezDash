import './sanad-test-guard';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { SanadLlmProvider } from '../sanad/llm/types';
import { JOB_POST_FIXTURES } from '../sanad/cv/fixtures-posts';
import { MASTER_CV_FIXTURES, ARABIC_EVAL_FIXTURES } from '../sanad/cv/fixtures';
import { fixtureMaster } from '../sanad/cv/fixture-master';

async function main() {
  const parser = await import('../../../scripts/sanad-evals/parser-eval.mjs');
  const tailor = await import('../../../scripts/sanad-evals/tailor-eval.mjs');
  const blocks = await import('../../../scripts/sanad-evals/false-block-eval.mjs');
  const runner = await import('../../../scripts/sanad-evals/runner.mjs');
  let factories = 0, calls = 0, writes = 0;
  const fake: SanadLlmProvider = { id: 'fake', model: 'offline', testOnly: true, trainsOnInputs: true,
    async structured() { calls++; return { json: { summary: null, bullets: [], whyMe: null } }; } };
  for (const script of [parser, tailor, blocks]) {
    assert.equal(await script.main([], { getProviders: async () => { factories++; return [fake]; }, write: async () => { writes++; }, log: () => {} }), 2);
    assert.equal(await script.main(['--liv'], { getProviders: async () => { factories++; return [fake]; }, log: () => {} }), 2);
  }
  assert.deepEqual({ factories, calls, writes }, { factories: 0, calls: 0, writes: 0 }, 'no --live means no provider discovery, calls, Firebase, or output');
  const matches = Object.fromEntries(parser.FIELDS.map(f => [f, true])) as Record<typeof parser.FIELDS[number], boolean>;
  assert.equal(parser.scoreParser([{ matches }]).passed, true);
  const failed = Array.from({ length: 20 }, (_, i) => ({ matches: { ...matches, language: i !== 0 } }));
  assert.equal(parser.scoreParser(failed).passed, true, '95% is accepted');
  failed[1].matches.language = false;
  assert.equal(parser.scoreParser(failed).passed, false);
  assert.equal(parser.scoreParser([{ matches: { ...matches, applyEmail: false } }]).passed, false, 'email requires 100%');
  assert.equal(parser.scoreParser([]).passed, false);
  const posts = parser.loadPosts();
  assert.equal(posts.length, 21);
  assert.equal(new Set(posts.map(p => p.id)).size, posts.length);
  for (const post of JOB_POST_FIXTURES) assert.equal(posts.find(p => p.id === `fixture:${post.id}`)?.rawText, post.description, 'I-T2 post text must not drift');
  const parserFake: SanadLlmProvider = { ...fake, async structured(req) {
    calls++;
    const post = posts.find(p => req.user === `<post>\n${p.rawText}\n</post>`)!;
    assert(post);
    return { json: { ...JOB_POST_FIXTURES[0].golden, ...post.expected } };
  } };
  const parsed = await parser.evaluateParser([parserFake]);
  assert.equal(parsed.summary.passed, true, 'annotated golden responses survive the real parser and verbatim checks');
  assert.equal(calls, 21);
  const addressCase = { ...posts[0], rawText: 'Accountant. CV to x+y@example.com', expected: { ...posts[0].expected, applyEmail: 'x.y@example.com' } };
  const exactAddress = await parser.evaluateParser([{ ...fake, async structured() { return { json: { ...JOB_POST_FIXTURES[0].golden,
    subjectInstruction: null, requestedFields: [], applyEmail: 'x+y@example.com' } }; } }], [addressCase]);
  assert.equal(exactAddress.summary.accuracy.applyEmail, 0, 'email scoring never normalizes away destination punctuation');
  const tailored = await tailor.evaluateTailoring([fake]);
  assert.equal(tailored.rows.length, MASTER_CV_FIXTURES.length * JOB_POST_FIXTURES.length);
  assert.equal(tailored.summary.lowestTen.length, 10);
  assert.equal(tailored.summary.falseFallbackRate, null, 'omitted output is not evidence of a false fallback');
  const scored = tailor.scoreTailoring([{ id: 'a', pieces: [
    { id: 'summary', status: 'fell_back', violations: ['uncovered_claim'], knownSafe: false },
    { id: 'whyMe', status: 'fell_back', violations: [], knownSafe: true },
    { id: 'bullet:c1', status: 'used', violations: [], knownSafe: true },
  ] }]);
  assert.equal(scored.falseFallbackRate, .5);
  assert.equal(scored.fallbackRate, 2 / 3);
  assert.equal(blocks.scoreFalseBlocks(Array.from({ length: 30 }, (_, i) => ({ blocked: i < 3 }))).passed, true);
  assert.equal(blocks.scoreFalseBlocks(Array.from({ length: 30 }, (_, i) => ({ blocked: i < 4 }))).passed, false);
  assert.equal(blocks.scoreFalseBlocks([]).passed, false);
  for (const fixture of ARABIC_EVAL_FIXTURES) assert.equal(fixtureMaster(fixture).lang, 'ar');
  const noAnswer = await blocks.evaluateFalseBlocks([{ ...fake, async structured() { return null; } }]);
  assert.equal(noAnswer.rows.length, 30);
  assert.equal(noAnswer.summary.falseBlockRate, 1, 'provider failures count as blocks');
  assert.equal(noAnswer.summary.passed, false);
  const translatedText = new Map<string, string>([
    ['الشركة الخيالية للاختبار', 'Fictional Test Company'], ['القاهرة، مصر', 'Cairo, Egypt'], ['القاهرة', 'Cairo'],
    ['يناير 2021 - يناير 2024', 'January 2021 - January 2024'], ['بكالوريوس', 'Bachelor'],
    ['الجامعة الخيالية للاختبار', 'Fictional Test University'], ['العربية', 'Arabic'], ['اللغة الأم', 'Native'],
  ]);
  const englishProfiles = [
    ['Civil', 'Civil Engineer', 'Reviewed concrete works in a fictional project.', 'Quantity surveying'],
    ['Electrical', 'Electrical Engineer', 'Reviewed electrical load distribution drawings in a fictional building.', 'Lighting design'],
    ['Mechanical', 'Mechanical Engineer', 'Followed pump maintenance in a fictional factory.', 'Preventive maintenance'],
    ['Accounting', 'General Accountant', 'Reviewed bank reconciliations in a fictional company.', 'Bank reconciliation'],
    ['Cost', 'Cost Accountant', 'Prepared production cost reports in a fictional factory.', 'Cost analysis'],
    ['Audit', 'Internal Auditor', 'Reviewed financial documents in a fictional company.', 'Internal auditing'],
  ];
  ARABIC_EVAL_FIXTURES.forEach((f, i) => {
    const [name, title, bullet, skill] = englishProfiles[i];
    translatedText.set(f.golden.name!, `Fictional ${name} Person`); translatedText.set(f.golden.headline!, title);
    translatedText.set(f.golden.summary[0], `${title} working in fictional establishments for testing only.`);
    translatedText.set(f.golden.experiences[0].bullets[0], bullet); translatedText.set(f.golden.skills[0], skill);
    translatedText.set(f.golden.education[0].field!, name);
  });
  let translationCalls = 0;
  const positive = await blocks.evaluateFalseBlocks([{ ...fake, async structured(req) {
    translationCalls++;
    const input = JSON.parse(req.user) as { clauses: { clauseId: string; text: string }[] };
    return { json: { clauses: input.clauses.map(c => {
      const text = translatedText.get(c.text); assert(text, 'every synthetic clause has an annotated translation');
      return { clauseId: c.clauseId, text };
    }) } };
  } }]);
  assert.equal(translationCalls, 30);
  assert.equal(positive.summary.falseBlockRate, 0, 'faithful fake translations pass the actual CV and composed-text validators');
  assert.equal(positive.summary.passed, true);
  assert.equal(runner.estimateWorstCase([fake], []), null, 'unknown tariffs fail closed');
  // Pin the file-output opt-in boundary as well as the dependency-injected offline runs.
  const source = readFileSync('scripts/sanad-evals/runner.mts', 'utf8');
  assert(source.indexOf("if (!argv.includes('--live'))") < source.indexOf('await (runtime.getProviders'));
  console.log('✓ I5 scripts refuse offline with zero calls/writes; parser thresholds, 40 tailoring pairs and 30 false-block pairs');
}
main().catch(() => { console.error('Sanad offline eval test failed'); process.exitCode = 1; });
