import './sanad-test-guard';
import assert from 'node:assert/strict';
import { startingMaster } from '../sanad/qa/correction-corpus';
import { finishMaster, validateMaster } from '../sanad/cv/master';
import { ARABIC_DUAL, ARABIC_RIGHT, rewriteTwinText, structuralTwin, syntheticContact } from '../sanad/qa/structural-twin';
import { capturePoppler } from '../sanad/qa/capture-poppler';
import { measureTwin } from '../sanad/qa/run-twin';
import type { PdfGateResult } from '../sanad/cv/pdf-gate';

async function main() {
  const source = Array.from({ length: 1500 }, (_, i) => `Confidentialsentinel${i} Protectcustomeridentity بشتغقظخثمنحس`).join(' ');
  const twinText = rewriteTwinText(source);
  const words = new Set(source.match(/\p{L}{3,}/gu));
  assert((twinText.match(/\p{L}{3,}/gu) ?? []).every(w => !words.has(w)), 'long synthetic source shares no word (3+ letters)');
  assert.notEqual(twinText, rewriteTwinText(source), 'CSPRNG draws are independent');

  const shape = `${ARABIC_RIGHT} | ${ARABIC_DUAL} | ء لا لأ لإ لآ ﻻ ﻷ ﻹ ﻵ ـ بِتٌّ ثًجٍ حُخَ شْص 0123456789 ٠١٢٣٤٥٦٧٨٩ ABC xyz Éé ()[] /\\ -–—،.% + @ \u200f\u202a\u202c\u2066\u2069`;
  for (let trial = 0; trial < 20; trial++) {
    const out = [...rewriteTwinText(shape)], chars = [...shape];
    assert.equal(out.length, chars.length);
    chars.forEach((c, i) => {
      if (ARABIC_RIGHT.includes(c)) assert(ARABIC_RIGHT.includes(out[i]));
      else if (ARABIC_DUAL.includes(c)) assert(ARABIC_DUAL.includes(out[i]));
      else if (/[ً-ْ]/u.test(c)) assert(/[ً-ْ]/u.test(out[i]));
      else if (/[0-9]/u.test(c)) assert(/[0-9]/u.test(out[i]));
      else if (/[٠-٩]/u.test(c)) assert(/[٠-٩]/u.test(out[i]));
      else if (/[A-ZÉ]/u.test(c)) assert(/[A-Z]/u.test(out[i]));
      else if (/[a-zé]/u.test(c)) assert(/[a-z]/u.test(out[i]));
      else if (/[\ufef5-\ufefc]/u.test(c)) assert.equal(out[i].charCodeAt(0) % 2, c.charCodeAt(0) % 2);
      else assert.equal(out[i], c, `layout position ${i}`);
      if (c === 'ل' && 'اأإآ'.includes(chars[i + 1] ?? '\0')) assert.equal(out[i], 'ل');
    });
  }
  const markedPairs = rewriteTwinText('لَأ لِإ لّآ');
  assert.match(markedPairs, /^ل[ً-ْ][اأإآ] ل[ً-ْ][اأإآ] ل[ً-ْ][اأإآ]$/u);
  console.log('✓ twin randomization: no source words, preserved joining classes, lam-alef pairs, marks, cases, digit scripts and punctuation/control positions');

  const master = startingMaster('engineer');
  const secrets: string[] = [];
  for (const c of master.clauses) {
    c.text = c.kind === 'email' ? 'confidentialidentity@privatehost.test'
      : c.kind === 'phone' ? '+20 (123) 456-7890' : c.kind === 'link' ? 'https://privatehost.test/confidentialidentity'
        : `Confidentialsentinel${c.id} Protectcustomeridentity`;
    secrets.push(...(c.text.match(/[A-Za-z]{3,}/g) ?? []));
  }
  master.source.promptVersion = 'Secretpromptmetadata';
  finishMaster(master);
  const before = structuredClone(master), twin = structuralTwin(master);
  assert.deepEqual(master, before);
  assert.deepEqual(validateMaster(twin), []);
  assert.notEqual(twin.hash, master.hash);
  const textValues = twin.clauses.map(c => c.text).join(' ');
  // Random letters can spell a short secret by chance ("test" did, ~0.35% of runs), so every
  // secret is checked as a whole word and only long ones (26^-8 odds) as a substring too.
  const twinWords = new Set(textValues.toLowerCase().match(/[a-z]{3,}/g) ?? []);
  for (const word of secrets) {
    assert(!twinWords.has(word.toLowerCase()), word);
    if (word.length >= 8) assert(!textValues.toLowerCase().includes(word.toLowerCase()), word);
  }
  assert(!JSON.stringify(twin).includes('Secretpromptmetadata'));
  assert.equal(twin.clauses.find(c => c.kind === 'phone')!.text, '+77 (777) 777-7777');
  assert.equal(syntheticContact('Private.Contact+23@Customer.test', 'email'), 'Xxxxxxx.Xxxxxxx+77@Xxxxxxxx.xxxx');
  assert.equal(syntheticContact('https://Customer.test/A-B/23?ref=Secret', 'link'), 'https://Xxxxxxxx.xxxx/X-X/11?xxx=Xxxxxx');
  assert.equal(syntheticContact('+٢٠ (١٢٣) ٤٥٦-٧٨٩٠', 'phone'), '+٧٧ (٧٧٧) ٧٧٧-٧٧٧٧');
  assert.equal(syntheticContact('https://[2001:db8::f]:54321/a', 'link'), 'https://[1111:aa1::a]:11111/x');
  console.log('✓ twin master uses fresh metadata, parsed dates, validated constructors/hash; fake real words never escape and source is unchanged');

  const capture = capturePoppler(async () => ({ stdout: 'synthetic /tmp/gate/input.pdf', stderr: 'stderr /tmp/gate/input.pdf' }));
  await capture.runner('/usr/bin/pdftotext', ['-enc', 'UTF-8', '/tmp/gate/input.pdf', '-'],
    { encoding: 'utf8', timeout: 15000, maxBuffer: 4096, windowsHide: true });
  assert.deepEqual(capture.calls, [{ file: 'pdftotext', args: ['-enc', 'UTF-8', '<pdf>', '-'], stdout: 'synthetic <pdf>', stderr: 'stderr <pdf>' }]);
  const failed = capturePoppler(async () => { throw { stdout: 'partial', stderr: 'failed', message: 'SECRET' }; });
  await assert.rejects(() => failed.runner('pdfinfo', ['/tmp/a.pdf'], { encoding: 'utf8', timeout: 1, maxBuffer: 1, windowsHide: true }));
  assert.deepEqual(failed.calls[0], { file: 'pdfinfo', args: ['<pdf>'], stdout: 'partial', stderr: 'failed' });

  const real = { ok: false, problems: ['poppler:split_words', 'engine_disagreement'] } as PdfGateResult;
  let calls = 0;
  const deps = { render: async () => ({ pdf: Buffer.from('synthetic'), pages: 1, squeezed: false, overPageLimit: false }),
    gate: async (_pdf: Uint8Array, _expect: unknown, opts?: { poppler?: unknown }) => {
      assert.equal(typeof opts?.poppler, 'function');
      calls++; return calls === 3 ? { ...real, problems: [...real.problems].reverse() } : { ...real, ok: true, problems: [] };
    } };
  const reproduced = await measureTwin(master, real, deps);
  assert.equal(reproduced.tried, 3); assert.equal(reproduced.reproduced, true);
  assert('pdfBase64' in reproduced);
  assert.equal(reproduced.pdfBase64, Buffer.from('synthetic').toString('base64'));
  calls = 0;
  const exhausted = await measureTwin(master, real, { ...deps, gate: async () => { calls++; return { ...real, ok: true, problems: [] }; } });
  assert.equal(exhausted.tried, 5); assert.equal(exhausted.reproduced, false); assert.equal(calls, 5);
  const passed = await measureTwin(master, { ...real, ok: true, problems: [] }, deps);
  assert.equal(passed.tried, 1); assert.equal(passed.reproduced, false);
  const interrupted = await measureTwin(master, real, { ...deps, render: async () => { throw new Error('Secretcustomerexception'); } });
  assert.equal(interrupted.tried, 1); assert.equal(interrupted.error, 'twin_failed');
  assert.deepEqual(interrupted.realCodes, [...real.problems].sort());
  assert(!JSON.stringify(interrupted).includes('Secretcustomerexception'));
  console.log('✓ fixture-shaped Poppler calls capture success/errors; twin stops at exact code-set reproduction, tries at most five and reports count');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
