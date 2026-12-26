import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { callStructured, claudeFirst, providerOrder, providerRefusal, transcribeAudio, SanadBudgetDenied, CUSTOMER_DATA_PROVIDERS, type SanadTranscriber, type SanadStructuredRequest } from '../sanad/llm/types';
import { fakeProvider, THROW, NO_ANSWER } from '../sanad/llm/fake';
import { anthropicProvider } from '../sanad/llm/providers/anthropic';
import { geminiPaidProvider, GEMINI_THINKING_BUDGET } from '../sanad/llm/providers/gemini';
import { getSanadLlmProviders, getSanadTranscribers } from '../sanad/llm/providers';
import { withLlmBudget, withAudioBudget, unbilledRefusal } from '../sanad/llm/budgeted';
import { SanadProviderHttpError, SanadProviderParseError } from '../sanad/llm/providers/http';
import { TARIFFS, findTariff, tariffExpiryWarnings, effectiveValidUntil, llmReserveMicroUsd, llmActualMicroUsd, audioReserveMicroUsd, audioActualMicroUsd } from '../sanad/budget/tariffs';
import { evaluateReserve } from '../sanad/budget/ledger';
import { sanadLog } from '../sanad/redact';
import { withLoopback } from './sanad-llm-test-server';
import { tinyWav } from './sanad-funnel-fixtures';

const env = { NODE_ENV: 'test' };
const factoryBudget = { db: {} as Firestore, pool: 'paid' as const, nowMs: Date.parse('2026-11-22') };
const req: SanadStructuredRequest<{ a: number }> = {
  label: 'boundary', system: 's', user: 'u', schema: z.object({ a: z.number() }), dataClass: 'customer', maxTokens: 100,
};
const audio = { bytes: new Uint8Array([0]), mimeType: 'audio/ogg', durationBoundSeconds: 3 };

async function main() {
  const mutableEnv: Record<string, string | undefined> = process.env;
  const originalNodeEnv = mutableEnv.NODE_ENV;
  try {
    mutableEnv.NODE_ENV = 'production';
    for (const supplied of [{}, { NODE_ENV: 'test' }]) {
      const textFake = fakeProvider({ a: 1 });
      let audioCalls = 0;
      const audioFake: SanadTranscriber = { id: 'fake', model: 'fake', trainsOnInputs: false, testOnly: true,
        async transcribe() { audioCalls++; return { text: 'unsafe', durationSeconds: 1 }; } };
      assert.equal(providerRefusal(textFake, 'public', supplied), 'test provider in production');
      assert.equal((await callStructured([textFake], req, supplied)).error, 'no_provider');
      assert.equal((await transcribeAudio([audioFake], audio, supplied)).error, 'no_provider');
      assert.equal(textFake.calls.length, 0);
      assert.equal(audioCalls, 0);
    }
  } finally {
    if (originalNodeEnv === undefined) delete mutableEnv.NODE_ENV;
    else mutableEnv.NODE_ENV = originalNodeEnv;
  }
  for (const json of [undefined, null, '', ' \t\n']) {
    const empty = { ...fakeProvider(json), async structured() {
      return { json, usage: { provider: 'fake', model: 'fake', inputTokens: 2, outputTokens: 1 } };
    } };
    const result = await callStructured([empty], { ...req, schema: z.unknown().default({ a: 1 }) }, env);
    assert.equal(result.value, null);
    assert.equal(result.attempts[0].outcome, 'null');
    assert.equal(result.usage.length, 1);
  }
  assert.deepEqual(CUSTOMER_DATA_PROVIDERS, ['anthropic', 'gemini-paid', 'groq-whisper']);
  for (const id of CUSTOMER_DATA_PROVIDERS) {
    assert.equal(providerRefusal({ id, trainsOnInputs: false, budgeted: true }, 'customer', env), null);
    assert.equal(providerRefusal({ id, trainsOnInputs: true, budgeted: true }, 'customer', env), 'provider may train on customer data');
  }
  assert.equal(providerRefusal({ id: 'other', trainsOnInputs: false, budgeted: true }, 'customer', env), 'provider not on the customer-data allowlist');
  assert.equal(providerRefusal({ id: 'other', trainsOnInputs: true, budgeted: true }, 'customer', env), 'provider may train on customer data');
  assert.equal(providerRefusal({ id: 'other', trainsOnInputs: true, testOnly: true }, 'customer', { NODE_ENV: 'production' }), 'test provider in production', 'production refusal has priority');
  assert.equal(providerRefusal({ id: 'fake', trainsOnInputs: false, testOnly: true }, 'customer', env), null);
  for (const id of ['anthropic', 'other']) {
    assert.equal(providerRefusal({ id, trainsOnInputs: false, budgeted: true }, 'public', env), null);
  }

  assert.deepEqual(getSanadLlmProviders({}, factoryBudget), []);
  assert.deepEqual(getSanadTranscribers({}, factoryBudget), []);
  const dashboard = { GROQ_API_KEY: 'dashboard', GEMINI_API_KEY: 'dashboard', GEMINI_API_KEY_1: 'dashboard', GOOGLE_GENAI_API_KEY: 'dashboard' };
  assert.deepEqual(getSanadLlmProviders(dashboard, factoryBudget), []);
  assert.deepEqual(getSanadTranscribers(dashboard, factoryBudget), []);
  assert.deepEqual(getSanadLlmProviders({ SANAD_ANTHROPIC_API_KEY: '  ', SANAD_GEMINI_API_KEY: '\n' }, factoryBudget), []);
  assert.deepEqual(getSanadTranscribers({ SANAD_GROQ_API_KEY: ' ' }, factoryBudget), []);
  for (const anthropic of [false, true]) for (const gemini of [false, true]) {
    const providers = getSanadLlmProviders({ SANAD_ANTHROPIC_API_KEY: anthropic ? ' loopback ' : '', SANAD_GEMINI_API_KEY: gemini ? ' loopback ' : '' }, factoryBudget);
    assert.deepEqual(providers.map((p) => p.id), [...(anthropic ? ['anthropic'] : []), ...(gemini ? ['gemini-paid', 'gemini-paid'] : [])]);
    if (anthropic) assert.equal(providers[0].model, 'claude-haiku-5-5');
    if (gemini) {
      // Default ladder: the moving alias, then a pinned model that answered when the alias was overloaded.
      assert.deepEqual(providers.slice(-2).map((p) => p.model), ['gemini-flash-latest', 'gemini-3.6-flash']);
      for (const p of providers.slice(-2)) assert.equal(providerRefusal(p, 'customer', env), 'provider may train on customer data');
    }
  }
  assert.deepEqual(getSanadLlmProviders({ SANAD_GEMINI_API_KEY: 'loopback', SANAD_GEMINI_MODEL: ' gemini-3.6-flash , gemini-flash-latest,gemini-3.6-flash ' }, factoryBudget)
    .map((p) => p.model), ['gemini-3.6-flash', 'gemini-flash-latest'], 'comma list, trimmed, de-duplicated, in order');
  for (const model of ['gemini-flash-latest', 'gemini-3.6-flash']) assert.ok(findTariff('gemini-paid', model, Date.parse('2026-11-22T12:00:00Z')), model);
  for (const paid of [undefined, '', 'false', 'TRUE', 'true', ' true ']) {
    const [p] = getSanadLlmProviders({ SANAD_GEMINI_API_KEY: ' loopback ', SANAD_GEMINI_PAID: paid, SANAD_GEMINI_MODEL: ' gemini-2.5-flash ' }, factoryBudget);
    assert.equal(p.model, 'gemini-2.5-flash');
    assert.equal(p.trainsOnInputs, paid?.trim() !== 'true');
  }
  assert.equal(getSanadLlmProviders({ SANAD_GEMINI_API_KEY: 'loopback', SANAD_GEMINI_MODEL: ' ' }, factoryBudget)[0].model, 'gemini-flash-latest');
  const [whisper] = getSanadTranscribers({ SANAD_GROQ_API_KEY: ' loopback ' }, factoryBudget);
  assert.deepEqual([whisper.id, whisper.model, whisper.trainsOnInputs], ['groq-whisper', 'whisper-large-v3', false]);

  // One key must not move every task: Claude goes first only where its eval passed, and last everywhere else.
  const line = [{ id: 'anthropic' }, { id: 'gemini-paid', model: 'a' }, { id: 'gemini-paid', model: 'b' }];
  assert.deepEqual(providerOrder(line, false), [line[1], line[2], line[0]]);
  assert.deepEqual(providerOrder([line[1], line[2], line[0]], true), line);
  assert.deepEqual(providerOrder([line[1]], true), [line[1]], 'no key, no change');
  const shares = { half: 0.5, all: 1, none: 0 }, customers = Array.from({ length: 2_000 }, (_, i) => `conv-${i}`);
  const share = customers.filter(id => claudeFirst('half', id, shares)).length / customers.length;
  assert.ok(share > 0.46 && share < 0.54, `half of the customers, got ${share}`);
  assert.ok(customers.slice(0, 50).every(id => claudeFirst('half', id, shares) === claudeFirst('half', id, shares)), 'one customer, one model');
  assert.deepEqual([claudeFirst('half', undefined, shares), claudeFirst('all', undefined, shares), claudeFirst('none', 'x', shares), claudeFirst('sanad.cv-extract', 'x', shares)], [false, true, false, false]);

  await withLoopback(async (primary) => {
    await withLoopback(async (unpaid) => {
      primary.respond({ error: 'outage' }, 500);
      unpaid.respond({ candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }] });
      const result = await callStructured([
        anthropicProvider({ apiKey: 'loopback', baseUrl: primary.baseUrl }),
        geminiPaidProvider({ apiKey: 'loopback', baseUrl: unpaid.baseUrl, model: 'gemini-flash-latest', paidConfirmed: false }),
      ], req, env);
      assert.equal(result.error, 'unavailable');
      assert.deepEqual(result.attempts.map((a) => a.outcome), ['skipped', 'threw'], 'Claude comes last on a task without an eval');
      assert.equal(primary.requests.length, 1);
      assert.equal(unpaid.requests.length, 0, 'customer input cannot leak to unpaid fallback');
    });
  });

  await withLoopback(async (primary) => {
    await withLoopback(async (unpaid) => {
      primary.respond({ error: 'outage' }, 500);
      const result = await callStructured([
        anthropicProvider({ apiKey: 'loopback', baseUrl: primary.baseUrl }),
        geminiPaidProvider({ apiKey: 'loopback', baseUrl: unpaid.baseUrl, model: 'gemini-flash-latest', paidConfirmed: false }),
      ], { ...req, dataClass: 'public', images: [{ mimeType: 'image/png', base64: 'AA==' }] }, env);
      assert.deepEqual(result.attempts.map((a) => a.outcome), ['skipped', 'threw'], 'Claude comes last on a task without an eval');
      assert.equal(primary.requests.length, 1);
      assert.equal(unpaid.requests.length, 0, 'public-labelled images remain customer data on fallback');
    });
  });

  const fake = fakeProvider({ a: 1 });
  const image = { mimeType: 'image/png' as const, base64: 'AA==' };
  const invalid = await callStructured([fake], { ...req, images: Array(4).fill(image) }, env);
  assert.equal(invalid.error, 'invalid_request');
  assert.equal(fake.calls.length, 0);
  assert.deepEqual(invalid.attempts, []);
  assert.deepEqual((await callStructured([fake], { ...req, images: Array(3).fill(image) }, env)).value, { a: 1 });

  const denied = { ...fakeProvider({ a: 1 }), async structured() { throw new SanadBudgetDenied('total_cap'); } };
  const originalWarn = sanadLog.warn;
  let warnings = 0;
  sanadLog.warn = () => { warnings++; };
  try {
    assert.equal((await callStructured([denied], req, env)).error, 'budget_exhausted');
    assert.deepEqual((await callStructured([denied], req, env)).attempts.map((a) => a.outcome), ['budget']);
    assert.equal(warnings, 0, 'budget denials are not logged as provider outages');
  } finally {
    sanadLog.warn = originalWarn;
  }
  assert.equal((await callStructured([denied, fakeProvider(THROW)], req, env)).error, 'unavailable');
  assert.equal((await callStructured([denied, fakeProvider(NO_ANSWER)], req, env)).error, 'unavailable');
  assert.deepEqual((await callStructured([denied, fake], req, env)).value, { a: 1 });

  let audioCalls = 0;
  const transcriber: SanadTranscriber = { id: 'groq-whisper', model: 'whisper-large-v3', trainsOnInputs: false, budgeted: true,
    async transcribe() { audioCalls++; return { text: 'hello', durationSeconds: null }; } };
  const unsafe = { ...transcriber, trainsOnInputs: true };
  assert.equal((await transcribeAudio([unsafe], audio, env)).error, 'no_provider');
  assert.equal((await transcribeAudio([{ ...transcriber, id: 'other' }], audio, env)).error, 'no_provider');
  assert.equal(audioCalls, 0);
  const audioDown = { ...transcriber, async transcribe() { throw new Error('test outage'); } };
  const audioDenied = { ...transcriber, async transcribe() { throw new SanadBudgetDenied('free_pool_cap'); } };
  const result = await transcribeAudio([audioDown, unsafe, transcriber], audio, env);
  assert.equal(result.text, 'hello');
  assert.equal(result.durationSeconds, null);
  assert.equal(audioCalls, 1);
  assert.deepEqual(result.attempts.map((a) => a.outcome), ['threw', 'skipped', 'ok']);
  assert.equal((await transcribeAudio([audioDenied], audio, env)).error, 'budget_exhausted');
  assert.equal((await transcribeAudio([audioDenied, audioDown], audio, env)).error, 'unavailable');
  assert.equal((await transcribeAudio([{ ...transcriber, testOnly: true }], audio, { NODE_ENV: 'production' })).error, 'no_provider');
  assert.equal((await transcribeAudio([{ ...transcriber, async transcribe() { return null; } }], audio, env)).error, 'unavailable');

  // Both boundaries log only fixed error classes and numeric HTTP status, never provider prose.
  const originalConsoleWarn = console.warn;
  const failureLogs: string[] = [];
  console.warn = (...args: unknown[]) => { failureLogs.push(args.map(String).join(' ')); };
  try {
    for (const error of [new Error('SYNTHETIC PRIVATE CV PROSE'), new SanadProviderHttpError(503),
      new SanadProviderParseError(), { name: 'SYNTHETIC PRIVATE CV PROSE', status: 'SYNTHETIC PRIVATE CV PROSE' }]) {
      if (error instanceof Error) { error.name = 'SYNTHETIC PRIVATE CV PROSE'; error.message = 'SYNTHETIC PRIVATE CV PROSE'; }
      const failed = { ...fakeProvider({ a: 1 }), async structured() { throw error; } };
      const failedAudio = { ...transcriber, async transcribe() { throw error; } };
      assert.equal((await callStructured([failed], { ...req, label: 'SYNTHETIC PRIVATE CV PROSE' }, env)).error, 'unavailable');
      assert.equal((await transcribeAudio([failedAudio], audio, env)).error, 'unavailable');
    }
    assert.equal(failureLogs.length, 8);
    assert.doesNotMatch(failureLogs.join('\n'), /SYNTHETIC PRIVATE CV PROSE/);
    assert.match(failureLogs.join('\n'), /"provider":"groq-whisper"/);
    for (const errorClass of ['error', 'http', 'parse', 'unknown']) assert.match(failureLogs.join('\n'), new RegExp(`"errorClass":"${errorClass}"`));
    assert.match(failureLogs.join('\n'), /"status":503/);
  } finally { console.warn = originalConsoleWarn; }

  const nowMs = Date.parse('2026-11-22T12:00:00Z');
  const haiku = findTariff('anthropic', 'claude-haiku-5-5', nowMs);
  const gemini = findTariff('gemini-paid', 'gemini-flash-latest', nowMs);
  const groq = findTariff('groq-whisper', 'whisper-large-v3', nowMs);
  assert.ok(haiku?.kind === 'llm' && gemini?.kind === 'llm' && groq?.kind === 'audio');
  const freshnessDeadline = Date.now() + 60 * 86_400_000;
  const expiryMs = Date.parse('2027-07-01');
  for (const tariff of TARIFFS) {
    // A dated row followed without a gap by the next price for the same models may end; the last row never does.
    const endMs = tariff.validUntil === undefined ? Infinity : Date.parse(tariff.validUntil);
    const successor = TARIFFS.find((next) => next.provider === tariff.provider && Date.parse(next.validFrom) === endMs + 1);
    if (successor) assert.deepEqual(successor.model, tariff.model, `${tariff.id}: the next price covers the same models`);
    else assert.ok(endMs > freshnessDeadline, `${tariff.id}: explicit tariff expiry must stay more than 60 days ahead of the test run`);
    const expiring = { ...tariff, validUntil: '2027-07-01' };
    for (const model of typeof tariff.model === 'string' ? [tariff.model] : tariff.model) {
      assert.equal(findTariff(tariff.provider, model, expiryMs, [expiring]), expiring, `${tariff.id}: exact expiry is inclusive`);
      assert.equal(findTariff(tariff.provider, model, expiryMs + 1, [expiring]), null, `${tariff.id}: expiry +1ms fails closed`);
      assert.equal(findTariff(tariff.provider, model, Date.parse(tariff.validFrom) - 1, [tariff]), null);
      if (successor) {
        assert.equal(findTariff(tariff.provider, model, endMs), tariff, `${tariff.id}: valid to its last millisecond`);
        assert.equal(findTariff(tariff.provider, model, endMs + 1), successor, `${tariff.id}: no gap before the next price`);
        continue;
      }
      assert.equal(findTariff(tariff.provider, model, expiryMs + 1), tariff, `${tariff.id}: current rate survives the old cutoff`);
      assert.equal(findTariff(tariff.provider, model, Date.parse('2030-01-01')), tariff, `${tariff.id}: current rate is open-ended`);
    }
    const threshold = expiryMs - 60 * 86_400_000;
    assert.deepEqual(tariffExpiryWarnings(threshold - 1, [expiring]), [], `${tariff.id}: no warning before 60 days`);
    assert.deepEqual(tariffExpiryWarnings(threshold, [expiring]),
      [{ id: tariff.id, provider: tariff.provider, validUntil: expiring.validUntil }], `${tariff.id}: warn at 60 days`);
    assert.equal(tariffExpiryWarnings(expiryMs + 1, [expiring]).length, 1, 'expired rates still warn');
  }
  assert.deepEqual(tariffExpiryWarnings(nowMs), [], 'open-ended rates need no expiry warning');
  const [oldPrice, newPrice] = TARIFFS.filter((t) => t.provider === 'gemini-paid');
  assert.ok(oldPrice.kind === 'llm' && newPrice.kind === 'llm');
  // A succeeded price is silent before and after its end; without its successor, or with one that misses a model or starts late, it warns.
  for (const at of ['2026-12-01', '2026-12-31', '2027-01-15']) {
    assert.deepEqual(tariffExpiryWarnings(Date.parse(at), [oldPrice, newPrice]), [], at);
    for (const rows of [[oldPrice], [oldPrice, { ...newPrice, model: 'gemini-flash-latest' }], [oldPrice, { ...newPrice, validFrom: '2027-01-01' }]]) {
      assert.deepEqual(tariffExpiryWarnings(Date.parse(at), rows).map((t) => t.id), [oldPrice.id], at);
    }
  }
  // Google's prices double on 2027-01-01; the ledger switches at the first instant of the day before (UTC).
  const switchMs = Date.parse('2026-12-31T00:00:00Z');
  for (const model of ['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.6-flash']) {
    assert.equal(findTariff('gemini-paid', model, switchMs - 1), oldPrice);
    assert.equal(findTariff('gemini-paid', model, switchMs), newPrice);
  }
  assert.deepEqual([oldPrice, newPrice].map((t) => [t.inMicroUsdPerMTok, t.outMicroUsdPerMTok, t.cachedInMicroUsdPerMTok, t.cacheMicroUsdPerMTokHour]),
    [[750_000, 3_750_000, 75_000, 500_000], [1_500_000, 7_500_000, 150_000, 1_000_000]]);
  const bill = { provider: 'gemini-paid', model: 'gemini-flash-latest', inputTokens: 4206, outputTokens: 300 };
  for (const [usage, before, after] of [
    [bill, 4280, 8559],
    [{ ...bill, cachedInputTokens: 4161 }, 1471, 2942],
    [{ ...bill, cachedInputTokens: 4161, cacheTokenHours: 2220 }, 2581, 5162],
    // The request that starts a cache: its own prompt, the writing, one hour of storage and the warm-up call.
    [{ ...bill, inputTokens: 4206 + 4161 + 16, outputTokens: 316, cachedInputTokens: 4161, cacheWriteTokens: 4161, cacheTokenHours: 4161 }, 9865, 19_730],
  ] as const) {
    assert.equal(llmActualMicroUsd(usage, oldPrice), before);
    assert.equal(llmActualMicroUsd(usage, newPrice), after);
  }
  for (const nonsense of [{ cachedInputTokens: 4207 }, { cachedInputTokens: -1 }, { cachedInputTokens: NaN }, { cacheWriteTokens: -1 },
    { cacheWriteTokens: Infinity }, { cacheTokenHours: -1 }, { cacheTokenHours: 0.5 }]) {
    assert.equal(llmActualMicroUsd({ ...bill, ...nonsense }, oldPrice), null, JSON.stringify(nonsense));
  }
  // Unknown cache prices never make a request cheaper: cached input costs the full rate, and storage keeps the whole reservation.
  assert.equal(llmActualMicroUsd({ ...bill, cachedInputTokens: 4161 }, { ...haiku, cachedInMicroUsdPerMTok: undefined }), llmActualMicroUsd(bill, haiku));
  // #176, Claude's cache: a tenth of the price to read, and a quarter more than one reading to write (the provider reports that quarter).
  const read = { ...bill, inputTokens: 3_000, outputTokens: 100 };
  assert.equal(llmActualMicroUsd(read, haiku), 350); assert.equal(llmActualMicroUsd({ ...read, cachedInputTokens: 2_500 }, haiku), 125); assert.equal(llmActualMicroUsd({ ...read, cacheWriteTokens: 625 }, haiku), 413);
  assert.equal(llmActualMicroUsd({ ...bill, cacheTokenHours: 1 }, haiku), null);
  // B6: an open-ended rate is treated as expiring checkedOn + 90 days for review warnings, so the
  // warning does eventually fire (Anthropic checked 2026-11-19 → effective expiry 2027-02-17).
  assert.ok(tariffExpiryWarnings(Date.parse('2026-12-20')).some((t) => t.id === 'anthropic-haiku-2026-11-19'),
    'the 90-day review window must warn before the effective expiry');
  assert.equal(effectiveValidUntil(TARIFFS[0]), '2027-02-17');
  // B6: the Haiku long-context tier (>100K input tokens) bills at 5x the base tier, in both
  // reservation and settlement. At exactly 100K the base tier still applies.
  assert.equal(llmActualMicroUsd({ provider: 'anthropic', model: 'claude-haiku-5-5', inputTokens: 100_000, outputTokens: 0 }, haiku), 10_000);
  assert.equal(llmActualMicroUsd({ provider: 'anthropic', model: 'claude-haiku-5-5', inputTokens: 100_001, outputTokens: 0 }, haiku), 50_001);
  const longReq = { ...req, user: 'x'.repeat(100_001) };
  assert.ok(llmReserveMicroUsd(longReq, haiku)! > llmReserveMicroUsd(req, haiku)! * 100, 'a >100K reserve uses the long-context tier');
  const later = { ...TARIFFS[0], id: 'later', validUntil: '2027-07-02' };
  const sooner = { ...TARIFFS[0], id: 'sooner', validUntil: '2027-07-01' };
  assert.deepEqual(tariffExpiryWarnings(expiryMs - 30 * 86_400_000, [later, sooner]).map(t => t.id), ['sooner', 'later'], 'nearest expiry first');
  assert.equal(findTariff('anthropic', 'claude-haiku-5-5', Date.parse('2026-11-18')), null);
  assert.equal(findTariff('anthropic', 'unknown', nowMs), null);
  assert.equal(findTariff('gemini-paid', 'gemini-pro', nowMs), null);
  const worked: SanadStructuredRequest<string> = { ...req, schema: z.string(), system: 'س', user: 'u', images: [image] };
  // UTF-8 input: 2 + 1 + 17 schema bytes + 200 overhead = 220, plus the image bound
  // (Haiku 5,000 → 5,220 in; 100 out). Gemini: 8,000 → 8,220 in; 100 + 512 capped thinking tokens out.
  assert.equal(llmReserveMicroUsd(worked, haiku), 572);
  assert.equal(gemini.extraOutputTokenBound, GEMINI_THINKING_BUDGET);
  assert.equal(llmReserveMicroUsd(worked, gemini), 8_460);
  assert.equal(llmReserveMicroUsd(worked, newPrice), 16_920);
  assert.ok(llmReserveMicroUsd(worked, gemini)! >= llmActualMicroUsd({ provider: 'gemini-paid', model: 'gemini-flash-latest',
    inputTokens: 8_220, outputTokens: worked.maxTokens! + GEMINI_THINKING_BUDGET }, gemini)!);
  assert.equal(llmActualMicroUsd({ provider: 'anthropic', model: 'claude-haiku-5-5', inputTokens: 10, outputTokens: 8 }, haiku), 5);
  for (const maxTokens of [undefined, 0, -1, Infinity, NaN]) assert.equal(llmReserveMicroUsd({ ...req, maxTokens }, haiku), null);
  assert.equal(audioReserveMicroUsd(3, groq), 309);
  assert.equal(audioActualMicroUsd(3, groq), 309);
  assert.equal(audioReserveMicroUsd(3_600, groq), 111_000);
  for (const seconds of [0, -1, Infinity, NaN]) assert.equal(audioReserveMicroUsd(seconds, groq), null);

  const caps = { total: 100, freePool: 30, anchorDay: 1 };
  const state = (spent: number) => ({ reserved: 0, spent, freeUsed: 0 });
  assert.deepEqual(evaluateReserve(state(49), 1, 'paid', caps).crossed, [0.5]);
  assert.deepEqual(evaluateReserve(state(79), 1, 'paid', caps).crossed, [0.8]);
  assert.deepEqual(evaluateReserve(state(0), 90, 'paid', caps).crossed, [0.5, 0.8]);
  assert.deepEqual(evaluateReserve(state(50), 1, 'paid', caps).crossed, []);

  const db = {} as Firestore;
  const opts = { db, pool: 'free' as const, nowMs };
  await assert.rejects(withLlmBudget(fake, opts).structured(req), (err: unknown) => err instanceof SanadBudgetDenied && err.reason === 'no_tariff');
  const known = fakeProvider({ a: 1 }, { id: 'anthropic', model: 'claude-haiku-5-5' });
  await assert.rejects(withLlmBudget(known, opts).structured({ ...req, maxTokens: undefined }), (err: unknown) => err instanceof SanadBudgetDenied && err.reason === 'unbounded');
  assert.equal(known.calls.length, 0);
  await assert.rejects(withAudioBudget(transcriber, opts).transcribe({ ...audio, bytes: new Uint8Array(), durationBoundSeconds: 0 }), (err: unknown) => err instanceof SanadBudgetDenied && err.reason === 'unbounded_audio');
  await assert.rejects(withAudioBudget({ ...transcriber, model: 'unknown' }, opts).transcribe(audio), (err: unknown) => err instanceof SanadBudgetDenied && err.reason === 'no_tariff');

  // Inject a failed transaction or a full ledger: neither may reach an LLM or audio provider.
  function budgetDb(storeFailure: boolean): Firestore {
    const doc = (path: string): unknown => ({ path, collection: (name: string) => ({ doc: (id: string) => doc(`${path}/${name}/${id}`) }) });
    return {
      doc,
      async runTransaction<T>(callback: (tx: unknown) => Promise<T>): Promise<T> {
        if (storeFailure) throw new Error('synthetic transaction failure');
        return callback({
          async get(ref: { path: string }) { return { exists: ref.path.split('/').length === 2,
            data: () => ({ reserved: 0, spent: 30_000_000, freeUsed: 0 }) }; },
          set() { assert.fail('a denied reservation must not write'); },
        });
      },
    } as unknown as Firestore;
  }
  const validAudio = { ...audio, bytes: tinyWav(), mimeType: 'audio/wav' };
  for (const storeFailure of [true, false]) {
    const options = { ...opts, db: budgetDb(storeFailure) };
    const provider = fakeProvider({ a: 1 }, { id: 'anthropic', model: 'claude-haiku-5-5' });
    const audioCallsBefore: number = audioCalls;
    const llmResult = await callStructured([withLlmBudget(provider, options)], req, env);
    const audioResult = await transcribeAudio([withAudioBudget(transcriber, options)], validAudio, env);
    for (const result of [llmResult, audioResult]) {
      assert.equal(result.error, storeFailure ? 'unavailable' : 'budget_exhausted', 'store outage stays distinct from cap exhaustion');
      assert.deepEqual(result.attempts.map(a => a.outcome), [storeFailure ? 'threw' : 'budget']);
    }
    assert.equal(provider.calls.length, 0, 'denied LLM reservation never invokes the provider');
    assert.equal(audioCalls, audioCallsBefore, 'denied audio reservation never invokes the provider');
  }
  // Definite request rejections release reservations; server errors and timeouts remain ambiguous.
  for (const status of [400, 401, 402, 403, 404, 413, 429]) assert.equal(unbilledRefusal(new SanadProviderHttpError(status)), true, String(status));
  for (const status of [500, 502, 503, 504, 529]) assert.equal(unbilledRefusal(new SanadProviderHttpError(status)), false, String(status));
  for (const err of [new SanadProviderHttpError(408), new Error('Sanad provider timeout'), null]) assert.equal(unbilledRefusal(err), false);
  sanadLog.info('test', 'customer-data boundary, factory isolation, tariff bounds, and denial outcomes passed');
}

main().catch((err) => { sanadLog.error('test', 'LLM boundary failed', err); process.exitCode = 1; });
