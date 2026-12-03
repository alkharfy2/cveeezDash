import './sanad-test-guard';
import assert from 'node:assert/strict';
import { generateFuzzCase, FUZZ_SHAPES } from '../sanad/qa/fuzz-generator';
import { validateMaster } from '../sanad/cv/master';
import { tailorFromMaster } from '../sanad/cv/tailor-code';
import { runFuzzCase, fuzzMeasurement } from '../sanad/qa/run-fuzz-case';
import type { PdfGateResult } from '../sanad/cv/pdf-gate';

async function main() {
  const seen = new Set<string>(), languages = new Set<string>(), text: string[] = [];
  for (let index = 0; index < 200; index++) {
    const generated = generateFuzzCase(7331, index);
    assert.deepEqual(generated, generateFuzzCase(7331, index));
    assert.deepEqual(validateMaster(generated.master), []);
    assert.equal(tailorFromMaster(generated.master, generated.brief, { years: 10 }).lang, generated.lang);
    generated.shapes.forEach(s => seen.add(s)); languages.add(generated.lang);
    for (const section of ['experiences', 'education', 'certifications', 'courses', 'activities', 'skills', 'languages', 'projects'] as const)
      assert(generated.master.sections[section].length);
    text.push(generated.master.clauses.map(c => c.text).join('\n'));
    assert(!JSON.stringify(generated).includes('private.customer'));
  }
  assert.deepEqual([...seen].sort(), [...FUZZ_SHAPES].sort());
  assert.deepEqual([...languages].sort(), ['ar', 'en']);
  const corpus = text.join('\n');
  // Assert actual generated content, not merely feature tags.
  for (const value of ['اأإآدذرزوؤةى', 'بئتثجحخسشصضطظعغفقكلمنهي', 'ء لا لأ لإ لآ', 'بِتٌّ', 'زفـبشـظق',
    'Excel SQL C++ Power BI .NET', '(AP), (AR), (KPI)', 'Excel / Google Sheets', '0123456789 ٠١٢٣٤٥٦٧٨٩',
    '2021 - 2024', '٢٠٢١ – ٢٠٢٤', '01/2021 — 12/2024', '٢٠٢١ إلى ٢٠٢٤', '2021 حتى 2024', '٢٠٢١ لـ٢٠٢٤',
    '(٣ سنوات و١١ شهراً)', '(75 ساعة تدريبية)', '٥٠٪ 50% ٥٠٠٠ جنيه $5,000', '@example.invalid', 'https://example.invalid'])
    assert(corpus.includes(value), value);
  for (const prefix of ['و', 'ب', 'ل', 'ال', 'بـ'])
    for (const tool of ['Excel', 'SQL', 'C++', 'Power BI', '.NET']) assert(corpus.includes(prefix + tool), prefix + tool);
  assert(text.some(t => t.split('\n').some(line => line.length > 300)), 'long wrapping bullets');
  assert(text.some(t => t.split('\n').some(line => (line.match(/[,،]/gu) ?? []).length >= 30)), 'long wrapping comma lists');
  assert.notEqual(generateFuzzCase(1, 0).master.hash, generateFuzzCase(2, 0).master.hash);
  assert.notEqual(generateFuzzCase(1, 0).master.hash, generateFuzzCase(1, 1).master.hash);
  console.log('✓ fuzz is deterministic per seed/index, independent across cases, valid; 200 cases cover every stress literal, prefix/tool combination, all sections and both languages');

  const calls: string[] = [];
  const gate = { ok: false, problems: ['poppler:missing_text'] } as PdfGateResult;
  const result = await runFuzzCase(42, 0, {
    renderMaster: async master => { calls.push('master'); assert.equal(master.source.promptVersion, 'qa-fuzz-v1');
      return { pdf: Buffer.from('synthetic-pdf'), pages: 1, squeezed: false, overPageLimit: false }; },
    renderTailored: async (master, selection) => { calls.push('tailored'); assert.equal(selection.masterHash, master.hash);
      return { pdf: Buffer.from('synthetic-tailored-pdf'), pages: 1, squeezed: false, overPageLimit: false }; },
    gate: async (_pdf, expect, opts) => { assert(expect.strings.length); assert(expect.identifiers?.some(s => s.includes('example.invalid')));
      assert.equal(typeof opts?.poppler, 'function'); return gate; },
  });
  assert.deepEqual(calls, ['master', 'tailored']);
  assert.equal(result.ok, false); assert(result.master); assert.equal(result.variants.length, 2);
  assert(result.variants.every(v => v.pdfBase64 && v.popplerCalls && v.selection));
  const stored = fuzzMeasurement(result);
  assert.deepEqual(Object.keys(stored).sort(), ['kind', 'seed', 'index', 'ok', 'problemCodes', 'variants'].sort());
  const serialized = JSON.stringify(stored);
  for (const forbidden of ['masterHash', 'clauses', 'pdfBase64', 'popplerCalls', 'selection', 'synthetic-pdf', 'example.invalid'])
    assert(!serialized.includes(forbidden));
  assert(!JSON.stringify(result).includes('Confidentialsentinel'));
  const failed = await runFuzzCase(42, 0, {
    renderMaster: async () => { throw new Error('PRIVATE'); }, renderTailored: async () => { throw new Error('PRIVATE'); },
    gate: async () => { throw new Error('not reached'); },
  });
  assert.deepEqual(failed.problemCodes, ['render_failed']); assert(failed.master); assert(!JSON.stringify(failed).includes('PRIVATE'));
  console.log('✓ fuzz runs both production dependency paths, returns synthetic failure artifacts and projects only reproducibility coordinates/status/codes for storage');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
