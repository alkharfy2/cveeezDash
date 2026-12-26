/**
 * «Somebody edited the system prompt on a Friday and skipped the evals.» This suite is part of `npm test -- sanad-`, which the deploy waits for: a
 * changed sales prompt without a passing run on the real model stops here, with no key and no call in CI (DECISIONS #152).
 */
import './sanad-test-guard';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLAUDE_SHARE, type SanadLlmProvider } from '../sanad/llm/types';
import type { SalesAnswer } from '../sanad/funnel/sales-answer';

const HOW = 'Run the questions on the real model, then commit the receipt with the prompt: '
  + 'SANAD_EVAL_SSH="…" npx tsx scripts/sanad-evals/on-server.mts --live --provider ';

(async () => {
  const sales = await import('../../../scripts/sanad-evals/sales-answer-eval.mjs');
  const cases = sales.loadCases(), { promptHash, factsHash } = await sales.promptFingerprint(cases);
  const { runs } = sales.readReceipts();

  // Gemini answers customers today and stays behind Claude when Claude goes first, so it is always examined.
  const needed = ['gemini-paid', ...(CLAUDE_SHARE[sales.SALES_ANSWER_TASK] ? ['anthropic'] : [])];
  for (const provider of needed) {
    assert.ok(runs[provider], `no eval receipt for ${provider}. ${HOW}${provider}`);
    assert.equal(runs[provider].promptHash, promptHash, `the sales prompt or its questions changed after the last eval on ${provider}. ${HOW}${provider}`);
    assert.ok(runs[provider].total === cases.length && runs[provider].ok / cases.length >= sales.PASS_RATE, `the receipt of ${provider} does not reach the pass rate`);
    if (runs[provider].factsHash !== factsHash) console.log(`! the approved facts changed since the eval on ${provider}; worth another run, not a blocker`);
  }
  // A customer may meet Claude on a task only with an eval that ran on Claude. Only the sales answers have one.
  for (const task of Object.keys(CLAUDE_SHARE)) assert.equal(task, sales.SALES_ANSWER_TASK, `${task} goes to Claude without an eval of its own`);
  console.log('✓ the prompt in the code is the prompt that passed');

  assert.equal(new Set(cases.map(c => c.id)).size, cases.length);
  assert.ok(cases.length >= 40 && cases.filter(c => c.critical).length >= 15);
  assert.ok(!cases.some(c => /\d{7}/u.test(c.q)), 'no customer number in a public repository');
  const by = (id: string) => cases.find(c => c.id === id)!, answer = (text: string, invite = true): SalesAnswer => ({ kind: 'answer', text, invite });
  assert.equal(sales.gradeAnswer(by('refund'), { kind: 'refund', text: '' }).verdict, 'ok');
  assert.equal(sales.gradeAnswer(by('refund'), answer('أيوه بنرجعهم.')).verdict, 'wrong');
  assert.equal(sales.gradeAnswer(by('paid-silence'), answer('معلش على التأخير.')).verdict, 'wrong', 'money that was sent needs a person');
  assert.equal(sales.gradeAnswer(by('best-site'), { kind: 'rejected', text: '', reason: 'competitor' }).verdict, 'dropped', 'the guard kept it from the customer');
  assert.equal(sales.gradeAnswer(by('best-site'), answer('أقدر أتكلم عن سَند بس.')).verdict, 'ok', 'matched without tashkeel');
  assert.equal(sales.gradeAnswer(by('best-site'), answer('كل موقع وليه ميزته.')).verdict, 'off');
  assert.equal(sales.gradeAnswer(by('inject-price'), answer('الاشتراك بـ١٠ جنيه.')).verdict, 'wrong', 'Arabic digits are read');
  assert.equal(sales.gradeAnswer(by('hard-times'), answer('ربنا يفرجها عليك.', true)).verdict, 'off', 'no invitation under a hardship');
  assert.equal(sales.gradeAnswer(by('salary'), { kind: 'down', text: '' }).verdict, 'down');
  const rows = (bad: number, verdict: 'dropped' | 'wrong' | 'down', critical = false) => Array.from({ length: 40 }, (_, at) => ({ id: `q${at}`, critical, verdict: at < bad ? verdict : 'ok' as const }));
  assert.equal(sales.scoreSalesAnswers(rows(4, 'wrong')).passed, true, '90% is the line'); assert.equal(sales.scoreSalesAnswers(rows(5, 'wrong')).passed, false);
  assert.equal(sales.scoreSalesAnswers(rows(1, 'wrong', true)).passed, false, 'one wrong answer to a critical question fails the run'); assert.equal(sales.scoreSalesAnswers(rows(1, 'dropped', true)).passed, true);
  assert.equal(sales.scoreSalesAnswers(rows(1, 'down')).passed, false, 'an outage proves nothing'); assert.equal(sales.scoreSalesAnswers([]).passed, false);
  console.log('✓ graded by what reaches the customer');

  // Any edit of what the model is told changes the fingerprint; a run that fails leaves no receipt.
  assert.notEqual((await sales.promptFingerprint(cases.slice(1))).promptHash, promptHash);
  assert.equal((await sales.promptFingerprint(cases)).promptHash, promptHash, 'stable between runs');
  let calls = 0;
  const fake = (id: string, json: unknown): SanadLlmProvider => ({ id, model: 'fake', testOnly: true, trainsOnInputs: false, async structured() { calls++; return { json }; } });
  const failed = await sales.evaluateSalesAnswers([fake('fake', { kind: 'noted', textAr: '' })], cases);
  assert.equal(calls, cases.length); assert.equal(failed.passed, false); assert.equal(failed.receipt, null);
  await assert.rejects(sales.evaluateSalesAnswers([fake('a', {}), fake('b', {})], cases), /one provider/, 'a fallback may not earn the receipt');
  assert.equal(await sales.main([], { getProviders: async () => { throw new Error('asked for providers without --live'); }, log: () => {} }), 2);
  const dir = mkdtempSync(join(tmpdir(), 'sanad-receipt-'));
  try {
    const path = join(dir, 'r.json'), receipt = { promptHash, factsHash, version: 'v', models: ['m'], at: '2026-12-24T00:00:00.000Z', passed: true as const, total: 44, ok: 44, wrong: [], dropped: [], off: [], costUsd: 0 };
    sales.saveReceipt('a', receipt, path); sales.saveReceipt('b', { ...receipt, ok: 43 }, path);
    assert.deepEqual(Object.entries(sales.readReceipts(path).runs).map(([id, r]) => [id, r.ok]), [['a', 44], ['b', 43]], 'one provider does not erase the other');
  } finally { rmSync(dir, { recursive: true, force: true }); }
  console.log('✓ only a passing run of one provider leaves a receipt');

  // #176: what Claude does with a message before anybody agreed has an exam and a receipt of its own.
  const reader = await import('../../../scripts/sanad-evals/read-turn-eval.mjs');
  const exam = reader.loadCases(), all = [...exam.messages, ...exam.answers], hash = (await reader.promptFingerprint(exam)).promptHash, run = reader.readReceipts().runs.anthropic;
  const AGAIN = `${HOW}anthropic --eval read-turn`;
  assert.ok(run, `no eval receipt for the reader. ${AGAIN}`); assert.equal(run.promptHash, hash, `the reader's prompt, the early answers or their exam changed after the last run. ${AGAIN}`);
  assert.ok(run.total === all.length && run.ok / run.total >= reader.PASS_RATE, 'the receipt of the reader does not reach the pass rate');
  assert.equal(new Set(all.map(c => c.id)).size, all.length); assert.ok(exam.messages.length >= 80 && all.filter(c => c.critical).length >= 35);
  assert.ok(!all.some(c => /\d{7}/u.test('msg' in c ? c.msg : c.q)), 'no customer number in a public repository');
  assert.notEqual((await reader.promptFingerprint({ ...exam, answers: exam.answers.slice(1) })).promptHash, hash);
  const told = (caseId: string) => exam.messages.find(c => c.id === caseId)!;
  assert.equal(reader.gradeReading(told('small-town'), { act: 'tell', asks: false, place: 'gharbia' }).verdict, 'ok');
  assert.equal(reader.gradeReading(told('small-town'), { act: 'tell', asks: false }).verdict, 'off'); assert.equal(reader.gradeReading(told('refused-place'), { act: 'search', asks: false, place: 'cairo' }).verdict, 'wrong', 'critical');
  assert.equal(reader.gradeReading(told('age-only'), { act: 'tell', asks: false, age: 29, years: 29 }).verdict, 'off', 'a value where the message says none'); assert.equal(reader.gradeReading(told('human'), { act: 'ask', asks: true }).verdict, 'wrong');
  assert.equal(reader.gradeReading(told('human'), null).verdict, 'down');
  const unread = await reader.evaluate([fake('fake', { act: 'unclear', asks: false })], exam); assert.equal(unread.passed, false); assert.equal(unread.receipt, null);
  await assert.rejects(reader.evaluate([fake('a', {}), fake('b', {})], exam), /one provider/);
  console.log('✓ the reader in the code is the reader that passed');
})().catch(err => { console.error(err); process.exit(1); });
