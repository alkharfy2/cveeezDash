import './sanad-test-guard';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { anthropicProvider } from '../sanad/llm/providers/anthropic';
import { geminiCachesIdle, geminiPaidProvider, GEMINI_THINKING_BUDGET } from '../sanad/llm/providers/gemini';
import { groqWhisperTranscriber } from '../sanad/llm/providers/groq-whisper';
import { callStructured, type SanadStructuredRequest } from '../sanad/llm/types';
import { structuredJsonSchema } from '../sanad/llm/schema';
import { SanadProviderHttpError, SanadProviderParseError } from '../sanad/llm/providers/http';
import { unbilledRefusal } from '../sanad/llm/budgeted';
import { sanadLog } from '../sanad/redact';
import { withLoopback, type CapturedRequest } from './sanad-llm-test-server';

const apiKey = 'loopback-contract-key';
const req: SanadStructuredRequest<{ a: number }> = {
  label: 'contract', system: 'Extract facts', user: 'private request body', schema: z.object({ a: z.number() }),
  dataClass: 'customer', maxTokens: 321,
  documents: [{ mimeType: 'application/pdf', base64: 'cGRm', pages: 2 }],
  images: [
    { mimeType: 'image/jpeg', base64: 'anBlZw==' },
    { mimeType: 'image/png', base64: 'cG5n' },
    { mimeType: 'image/webp', base64: 'd2VicA==' },
  ],
};
const audio = { bytes: new Uint8Array([1, 2, 3]), mimeType: 'audio/ogg', durationBoundSeconds: 30 };
const env = { NODE_ENV: 'test' };

/** Explicit prompt caching against a loopback that behaves like Google's API; the clock only moves when a step says so. */
async function promptCaching() {
  const realNow = Date.now, realWarn = console.warn, realLog = console.log;
  let now = realNow();
  Date.now = () => now;
  const wait = (minutes: number) => { now += minutes * 60_000; };
  const logs: string[] = [];
  console.warn = console.log = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
  const PROMPT = 4206, CACHED = 4161;
  const own = { provider: 'gemini-paid', model: 'gemini-flash-latest', inputTokens: PROMPT, outputTokens: 10 };
  const starter = { ...own, inputTokens: PROMPT + PROMPT + 16, cachedInputTokens: PROMPT, cacheWriteTokens: PROMPT, cacheTokenHours: PROMPT, outputTokens: 26 };
  const cached = { ...own, cachedInputTokens: CACHED };
  type Kind = 'plain' | 'cached' | 'create' | 'warm' | 'extend';
  const kindOf = (r: CapturedRequest): Kind => r.method === 'PATCH' ? 'extend' : r.url.endsWith('/cachedContents') ? 'create'
    : !JSON.parse(r.body).cachedContent ? 'plain' : r.body.includes('"ping"') ? 'warm' : 'cached';

  type Step = { ask: (over?: Partial<SanadStructuredRequest<unknown>>, key?: string, model?: string) => Promise<unknown>; kinds: () => Kind[];
    requests: CapturedRequest[]; fail: Partial<Record<Kind, number | 'stall' | Promise<void>>> };
  const scenario = (run: (step: Step) => Promise<void>, timeoutMs?: number) => withLoopback(async ({ baseUrl, requests, handle }) => {
    const fail: Step['fail'] = {};
    let names = 0, seen = 0;
    handle(async (request) => {
      const kind = kindOf(request), trouble = fail[kind];
      if (trouble === 'stall') return null;
      if (typeof trouble === 'number') return { body: { error: 'private body' }, status: trouble };
      await trouble;
      if (kind === 'create') return { body: { name: `cachedContents/c${++names}`, usageMetadata: { totalTokenCount: CACHED } } };
      if (kind === 'extend') return { body: {} };
      return { body: { candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }], usageMetadata: { promptTokenCount: PROMPT, candidatesTokenCount: 10,
        ...(kind === 'plain' ? {} : { cachedContentTokenCount: CACHED }) } } };
    });
    await run({ requests, fail,
      async ask(over = {}, key = apiKey, model = 'gemini-flash-latest') {
        const answer = await geminiPaidProvider({ apiKey: key, baseUrl, model, paidConfirmed: true, timeoutMs }).structured({
          label: 'cache', system: 'SHARED RULES '.repeat(400), user: 'PRIVATE CV', schema: req.schema, dataClass: 'customer', maxTokens: 50, cacheSystem: true, ...over });
        assert.deepEqual(answer?.json, { a: 1 });
        return answer?.usage;
      },
      /** What reached the server since the last look. */
      kinds() { const fresh = requests.slice(seen).map(kindOf); seen = requests.length; return fresh; },
    });
    await geminiCachesIdle();
  });
  /** Two requests and the background work: the cache is ready. */
  const ready = async ({ ask, kinds }: Step) => {
    await ask(); await ask(); await geminiCachesIdle();
    assert.deepEqual(kinds(), ['plain', 'plain', 'create', 'warm']);
  };

  try {
    // The first request buys nothing; the second starts a cache but nobody waits for it; the third uses it.
    await scenario(async (step) => {
      const { ask, kinds, requests, fail } = step;
      assert.deepEqual(await ask(), own);
      await geminiCachesIdle();
      assert.deepEqual(kinds(), ['plain'], 'a lonely request never starts a cache');
      wait(59);
      let open!: () => void;
      fail.create = new Promise<void>((resolve) => { open = resolve; });
      assert.deepEqual(await ask(), starter, 'the starter reports the writing, one hour of storage and the warm-up');
      assert.deepEqual(await ask(), own, 'answered while the cache is still being created, which starts once');
      open(); await geminiCachesIdle();
      assert.deepEqual(kinds().sort(), ['create', 'plain', 'plain', 'warm']);
      assert.deepEqual(await ask({ images: req.images }), cached);
      assert.deepEqual(kinds(), ['cached']);
      const plain = JSON.parse(requests[0].body), use = JSON.parse(requests.at(-1)!.body);
      const create = requests.find((r) => kindOf(r) === 'create')!, warm = requests.find((r) => kindOf(r) === 'warm')!;
      assert.equal(create.url, '/v1beta/cachedContents');
      assert.deepEqual(JSON.parse(create.body), { model: 'models/gemini-flash-latest', systemInstruction: plain.systemInstruction, ttl: '3600s' });
      assert.deepEqual(JSON.parse(warm.body), { cachedContent: 'cachedContents/c1', contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
        generationConfig: { maxOutputTokens: 16, thinkingConfig: { thinkingBudget: 0 } } });
      for (const r of [create, warm]) { assert.ok(!r.body.includes('PRIVATE CV')); assert.equal(r.headers['x-goog-api-key'], apiKey); assert.ok(!r.url.includes(apiKey)); }
      assert.equal(use.cachedContent, 'cachedContents/c1');
      assert.equal('systemInstruction' in use, false);
      assert.deepEqual(use.generationConfig, plain.generationConfig);
      assert.equal(use.contents[0].parts.length, 4); assert.deepEqual(use.contents[0].parts[3], { text: 'PRIVATE CV' });
      // Other rules, another key or another model never meet this cache, and neither does a request that did not ask for one.
      await ask({ system: 'OTHER RULES' }); await ask({ schema: z.object({ a: z.number(), b: z.string().optional() }) });
      await ask({}, 'loopback-other-key'); await ask({}, apiKey, 'gemini-3.6-flash');
      for (let i = 0; i < 3; i++) assert.deepEqual(await ask({ cacheSystem: undefined }), own);
      await geminiCachesIdle();
      assert.deepEqual(kinds(), Array(7).fill('plain'));
    });

    // Requests further apart than one TTL never pay for a cache.
    await scenario(async ({ ask, kinds }) => {
      for (let i = 0; i < 3; i++) { await ask(); wait(60); }
      await geminiCachesIdle();
      assert.deepEqual(kinds(), ['plain', 'plain', 'plain']);
    });

    // A cache in use is extended once past half its life, and that request reports the extra storage.
    await scenario(async (step) => {
      const { ask, kinds, requests, fail } = step;
      await ready(step);
      wait(29); assert.deepEqual(await ask(), cached);
      assert.deepEqual(kinds(), ['cached']);
      wait(2);
      const both = await Promise.all([ask(), ask()]) as { cacheTokenHours?: number }[];
      await geminiCachesIdle();
      assert.deepEqual(kinds().sort(), ['cached', 'cached', 'extend']);
      // 31 minutes bought back plus the minute the call may take: 4,161 × 32/60.
      assert.deepEqual(both.map((u) => u.cacheTokenHours).sort(), [2220, undefined]);
      const patch = requests.find((r) => kindOf(r) === 'extend')!;
      assert.equal(patch.url, '/v1beta/cachedContents/c1?updateMask=ttl');
      assert.deepEqual(JSON.parse(patch.body), { ttl: '3600s' });
      wait(29); assert.deepEqual(await ask(), cached, 'alive at its original end');
      // A failed extension is not repeated: the cache runs out, is left alone in its last minute, and a new one is made.
      fail.extend = 500;
      wait(2); await ask(); await geminiCachesIdle(); await ask(); await geminiCachesIdle();
      assert.deepEqual(kinds(), ['cached', 'cached', 'extend', 'cached']);
      wait(27); assert.deepEqual(await ask(), cached);
      wait(1.5); assert.equal((await ask() as { cacheWriteTokens?: number }).cacheWriteTokens, CACHED);
      await geminiCachesIdle(); await ask();
      assert.deepEqual(kinds(), ['cached', 'plain', 'create', 'warm', 'cached']);
      assert.equal(JSON.parse(requests.at(-1)!.body).cachedContent, 'cachedContents/c2');
    });

    // A cache Google no longer honours costs the customer one quick extra call, not the answer, and is not remade at once.
    for (const status of [400, 403, 404]) await scenario(async (step) => {
      const { ask, kinds, fail } = step;
      await ready(step);
      fail.cached = status;
      assert.deepEqual(await ask(), own);
      assert.deepEqual(kinds(), ['cached', 'plain'], String(status));
      assert.deepEqual(await ask(), own); await geminiCachesIdle();
      assert.deepEqual(kinds(), ['plain']);
      delete fail.cached;
      wait(11); await ask(); await geminiCachesIdle(); await ask();
      assert.deepEqual(kinds(), ['plain', 'create', 'warm', 'cached']);
    });
    // Refused both ways, the request itself is bad: the refusal reaches the caller and the cache survives.
    await scenario(async (step) => {
      const { ask, kinds, fail } = step;
      await ready(step);
      fail.cached = fail.plain = 400;
      await assert.rejects(ask(), (err: unknown) => err instanceof SanadProviderHttpError && err.status === 400);
      fail.cached = fail.plain = undefined;
      assert.deepEqual(await ask(), cached);
      assert.deepEqual(kinds(), ['cached', 'plain', 'cached']);
    });

    // Possibly billed failures are never repeated; the next customers go without the cache for ten minutes, then use it again.
    for (const trouble of ['stall', 500, 503] as const) await scenario(async (step) => {
      const { ask, kinds, fail } = step;
      await ready(step);
      fail.cached = trouble;
      await assert.rejects(ask(), trouble === 'stall' ? /timeout/ : new RegExp(String(trouble)));
      await geminiCachesIdle();
      assert.deepEqual(kinds(), ['cached'], String(trouble));
      delete fail.cached;
      assert.deepEqual(await ask(), own); await geminiCachesIdle();
      assert.deepEqual(kinds(), ['plain']);
      wait(11); assert.deepEqual(await ask(), cached);
      assert.deepEqual(kinds(), ['cached']);
    }, 250);
    await scenario(async (step) => {
      await ready(step);
      step.fail.cached = 429;
      await assert.rejects(step.ask(), /429/);
      assert.deepEqual(step.kinds(), ['cached'], 'a rate limit is not repeated either');
      delete step.fail.cached;
      assert.deepEqual(await step.ask(), cached, 'and is not held against the cache');
    });

    // Creation or warm-up failures reach no customer, and each failure doubles the wait before the next try.
    for (const [failing, trouble, calls] of [['create', 500, ['create']], ['create', 'stall', ['create']], ['warm', 503, ['create', 'warm']]] as const) {
      await scenario(async (step) => {
        const { ask, kinds, fail } = step;
        fail[failing] = trouble;
        await ask(); await ask(); await geminiCachesIdle();
        assert.deepEqual(kinds(), ['plain', 'plain', ...calls]);
        for (const [minutes, tries] of [[9, []], [2, calls], [19, []], [2, calls]] as const) {
          wait(minutes); assert.deepEqual((await ask() as typeof own).outputTokens, tries.length ? 26 : 10); await geminiCachesIdle();
          assert.deepEqual(kinds(), ['plain', ...tries], `${failing} ${minutes}`);
        }
        delete fail[failing];
        wait(41); await ask(); await geminiCachesIdle(); await ask();
        assert.deepEqual(kinds(), ['plain', 'create', 'warm', 'cached']);
      }, 250);
    }

    // At most 20 texts are remembered, the least recently used goes first.
    await scenario(async (step) => {
      const { ask, kinds } = step;
      await ready(step);
      for (let i = 0; i < 19; i++) await ask({ system: `RULES ${i}` });
      assert.deepEqual(await ask(), cached);
      for (let i = 0; i < 20; i++) await ask({ system: `MORE RULES ${i}` });
      assert.deepEqual(await ask(), own);
      assert.equal(kinds().filter((k) => k === 'create').length, 0);
    });

    // An answer without a bill cannot report what a cache costs, so it starts none.
    await withLoopback(async ({ baseUrl, requests, respond }) => {
      respond({ candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }] });
      const provider = geminiPaidProvider({ apiKey, baseUrl, model: 'gemini-flash-latest', paidConfirmed: true });
      for (let i = 0; i < 3; i++) assert.equal((await provider.structured({ ...req, cacheSystem: true }))?.usage, undefined);
      await geminiCachesIdle();
      assert.equal(requests.length, 3);
    });
    assert.ok(logs.some((line) => line.includes('cache ready')) && logs.some((line) => line.includes('cache failed')));
    assert.doesNotMatch(logs.join('\n'), /PRIVATE CV|SHARED RULES|private body|loopback-|cachedContents/);
  } finally { Date.now = realNow; console.warn = realWarn; console.log = realLog; }
}

async function main() {
  await promptCaching();
  await withLoopback(async ({ baseUrl, requests, respond }) => {
    const provider = anthropicProvider({ apiKey, baseUrl });
    respond({ content: [{ type: 'text', text: 'ignored' }, { type: 'tool_use', name: 'other', input: {} }, { type: 'tool_use', name: 'emit', input: { a: 7 } }], usage: { input_tokens: 17, output_tokens: 9 } });
    const answer = await provider.structured(req);
    assert.deepEqual(answer?.json, { a: 7 });
    assert.deepEqual(answer?.usage, { provider: 'anthropic', model: 'claude-haiku-5-5', inputTokens: 17, outputTokens: 9 });
    const wire = requests[0];
    assert.equal(wire.method, 'POST');
    assert.equal(wire.url, '/v1/messages');
    assert.ok(!wire.url.includes(apiKey));
    assert.equal(wire.headers['x-api-key'], apiKey);
    assert.equal(wire.headers['anthropic-version'], '2023-06-01');
    assert.equal(wire.headers['content-type'], 'application/json');
    const body = JSON.parse(wire.body);
    assert.equal(body.model, provider.model);
    assert.equal(body.max_tokens, 321);
    assert.equal(body.system, req.system);
    assert.deepEqual(body.tool_choice, { type: 'tool', name: 'emit' });
    assert.equal(body.tools[0].name, 'emit');
    assert.ok(body.tools[0].description);
    assert.equal('$schema' in body.tools[0].input_schema, false);
    assert.deepEqual(body.tools[0].input_schema, structuredJsonSchema(req));
    assert.deepEqual(body.messages, [{ role: 'user', content: [
      ...req.documents!.map((doc) => ({ type: 'document', source: { type: 'base64', media_type: doc.mimeType, data: doc.base64 } })),
      ...req.images!.map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.base64 } })),
      { type: 'text', text: req.user },
    ] }]);
    // #176: the shared rules are cached at Claude. Its bill leaves the cached part out of `input_tokens`; ours counts the whole prompt, and a write as a quarter more.
    for (const cacheSystem of [true, 'claude'] as const) {
      respond({ content: [{ type: 'tool_use', name: 'emit', input: { a: 7 } }], usage: { input_tokens: 40, output_tokens: 9, cache_read_input_tokens: cacheSystem === true ? 0 : 4_200, cache_creation_input_tokens: cacheSystem === true ? 4_201 : 0 } });
      const cached = await provider.structured({ ...req, cacheSystem });
      assert.deepEqual(JSON.parse(requests[requests.length - 1].body).system, [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }]);
      assert.deepEqual(cached?.usage, { provider: 'anthropic', model: 'claude-haiku-5-5', inputTokens: cacheSystem === true ? 4_241 : 4_240, outputTokens: 9, ...(cacheSystem === true ? { cacheWriteTokens: 1_051 } : { cachedInputTokens: 4_200 }) });
    }
    for (const truncated of [true, false]) {
      respond({ stop_reason: truncated ? 'max_tokens' : 'end_turn', content: truncated ? [{ type: 'tool_use', name: 'emit', input: { a: 1 } }] : [], usage: { input_tokens: 20, output_tokens: 321 } });
      const result = await callStructured([provider], req, env);
      assert.equal(result.value, null);
      assert.deepEqual(result.attempts.map((a) => a.outcome), ['null']);
      assert.equal(result.usage[0].outputTokens, 321, 'billed usage survives a missing answer');
    }
    const before = requests.length;
    await assert.rejects(provider.structured({ ...req, maxTokens: undefined }), /maxTokens/);
    assert.equal(requests.length, before, 'unbounded requests never reach the adapter');
    for (const input of [undefined, null, '', []]) {
      respond({ content: [{ type: 'tool_use', name: 'emit', input }], usage: { input_tokens: 2, output_tokens: 3 } });
      assert.equal((await provider.structured(req))?.noAnswer, true);
      const result = await callStructured([provider], { ...req, schema: req.schema.default({ a: 42 }) }, env);
      assert.equal(result.value, null, 'missing emit input must not activate a schema default');
      assert.equal(result.attempts[0].outcome, 'null');
      assert.equal(result.usage[0].outputTokens, 3);
    }
  });

  assert.equal(GEMINI_THINKING_BUDGET, 512);
  for (const model of ['gemini-flash-latest', 'gemini-3.6-flash']) await withLoopback(async ({ baseUrl, requests, respond }) => {
    const provider = geminiPaidProvider({ apiKey, baseUrl, model, paidConfirmed: true });
    const usageMetadata = { promptTokenCount: 19, candidatesTokenCount: 4, thoughtsTokenCount: 6 };
    respond({ candidates: [{ content: { parts: [{ text: '{"a":' }, { text: '8}' }] } }], usageMetadata });
    const answer = await provider.structured(req);
    assert.deepEqual(answer?.json, { a: 8 });
    assert.deepEqual(answer?.usage, { provider: 'gemini-paid', model: provider.model, inputTokens: 19, outputTokens: 10 });
    const wire = requests[0];
    assert.equal(wire.method, 'POST');
    assert.equal(wire.url, `/v1beta/models/${model}:generateContent`);
    assert.ok(!wire.url.includes(apiKey));
    assert.equal(wire.headers['x-goog-api-key'], apiKey);
    const body = JSON.parse(wire.body);
    assert.deepEqual(body.generationConfig, {
      responseMimeType: 'application/json', maxOutputTokens: req.maxTokens! + GEMINI_THINKING_BUDGET,
      thinkingConfig: { thinkingBudget: GEMINI_THINKING_BUDGET },
    });
    assert.equal(body.systemInstruction.parts.length, 1);
    const [instructions, schema] = body.systemInstruction.parts[0].text.split('JSON Schema:\n');
    assert.ok(instructions.startsWith(`${req.system}\n\nAnswer with JSON only`));
    assert.match(instructions, /compact on one line/); assert.match(instructions, /never as \\u escapes/);
    assert.equal(schema, JSON.stringify(structuredJsonSchema(req)));
    assert.deepEqual(body.contents, [{ role: 'user', parts: [
      ...req.documents!.map((doc) => ({ inlineData: { mimeType: doc.mimeType, data: doc.base64 } })),
      ...req.images!.map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.base64 } })), { text: req.user },
    ] }]);
    for (const text of ['not json', '']) {
      respond({ candidates: [{ content: { parts: [{ text }] } }], usageMetadata });
      const result = await callStructured([provider], req, env);
      assert.equal(result.value, null);
      assert.deepEqual(result.attempts, [{ provider: 'gemini-paid', outcome: 'null', reason: 'unparseable' }]);
      assert.equal(result.usage[0].outputTokens, 10);
    }
    // A truncated answer is unusable even when its JSON happens to parse.
    for (const text of ['{"a":8}', '{"a":', '']) {
      respond({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text }] } }], usageMetadata });
      const answer = await provider.structured(req);
      assert.equal(answer?.noAnswer, true);
      assert.equal(answer?.reason, 'max_tokens');
      const result = await callStructured([provider], req, env);
      assert.equal(result.value, null);
      assert.equal(result.error, 'unavailable');
      assert.deepEqual(result.attempts, [{ provider: 'gemini-paid', outcome: 'null', reason: 'max_tokens' }]);
      assert.equal(result.usage[0].outputTokens, 10, 'truncation preserves billed thinking and answer tokens');
    }
    respond({ usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 } });
    const empty = await provider.structured(req);
    assert.equal(empty?.noAnswer, true);
    assert.equal(empty?.reason, 'unparseable');
    assert.equal(empty?.usage?.outputTokens, 2);
    for (const value of ['', '  ']) {
      respond({ candidates: [{ content: { parts: [{ text: JSON.stringify(value) }] } }], usageMetadata });
      const result = await callStructured([provider], { ...req, schema: z.string() }, env);
      assert.equal(result.value, null);
      assert.equal(result.attempts[0].outcome, 'null');
      assert.equal(result.usage[0].outputTokens, 10);
    }
    const before = requests.length;
    await assert.rejects(provider.structured({ ...req, maxTokens: undefined }), /maxTokens/);
    assert.equal(requests.length, before);
  });

  await withLoopback(async ({ baseUrl, requests, respond }) => {
    const transcriber = groqWhisperTranscriber({ apiKey, baseUrl });
    respond({ text: 'hello', duration: 12.3, segments: [{ end: 99 }] });
    assert.deepEqual(await transcriber.transcribe(audio), { text: 'hello', durationSeconds: 12.3 });
    const wire = requests[0];
    assert.equal(wire.method, 'POST');
    assert.equal(wire.url, '/openai/v1/audio/transcriptions');
    assert.ok(!wire.url.includes(apiKey));
    assert.equal(wire.headers.authorization, `Bearer ${apiKey}`);
    assert.match(wire.headers['content-type']!, /^multipart\/form-data; boundary=/);
    for (const [name, value] of [['model', 'whisper-large-v3'], ['temperature', '0'], ['response_format', 'verbose_json']]) {
      assert.ok(wire.body.includes(`name="${name}"\r\n\r\n${value}\r\n`));
    }
    assert.ok(wire.body.includes('name="file"; filename="audio.ogg"'));
    respond({ text: 'segments', segments: [{ end: 2 }, { end: 7.25 }] });
    assert.equal((await transcriber.transcribe(audio))?.durationSeconds, null, 'segments do not establish billed duration');
    respond({ text: 'segments', duration: 'unknown', segments: [{ end: 8 }] });
    assert.equal((await transcriber.transcribe(audio))?.durationSeconds, null, 'non-numeric duration retains the reservation');
    respond({ text: 'no duration' });
    assert.equal((await transcriber.transcribe(audio))?.durationSeconds, null);
    respond({ text: '  ', duration: 3 });
    assert.equal(await transcriber.transcribe(audio), null);
    respond({ text: 'format' });
    for (const [mimeType, ext] of [['audio/mpeg', 'mp3'], ['audio/wav', 'wav'], ['audio/mp4', 'm4a'], ['audio/webm', 'webm']]) {
      await transcriber.transcribe({ ...audio, mimeType });
      assert.ok(requests[requests.length - 1].body.includes(`filename="audio.${ext}"`));
    }
    const before = requests.length;
    await assert.rejects(transcriber.transcribe({ ...audio, bytes: new Uint8Array(25 * 1024 * 1024 + 1) }), /25 MB/);
    assert.equal(requests.length, before);
  });

  const adapters = [
    (baseUrl: string, timeoutMs?: number) => () => anthropicProvider({ apiKey, baseUrl, timeoutMs }).structured(req),
    (baseUrl: string, timeoutMs?: number) => () => geminiPaidProvider({ apiKey, baseUrl, timeoutMs, model: 'gemini-flash-latest', paidConfirmed: true }).structured(req),
    (baseUrl: string, timeoutMs?: number) => () => groqWhisperTranscriber({ apiKey, baseUrl, timeoutMs }).transcribe(audio),
  ];
  for (const adapter of adapters) {
    await withLoopback(async ({ baseUrl, requests, respond, stall }) => {
      // An empty 200 body is malformed JSON, not an HTTP refusal.
      respond(undefined);
      const beforeMalformed = requests.length;
      await assert.rejects(adapter(baseUrl)(), (err: unknown) => {
        assert.ok(err instanceof SanadProviderParseError);
        assert.ok(!(err instanceof SanadProviderHttpError));
        assert.equal(err.message, 'Sanad provider invalid JSON');
        assert.equal('cause' in err, false, 'parse errors never retain the response body');
        assert.equal(unbilledRefusal(err), false, 'malformed successful replies retain the budget reservation');
        return true;
      });
      assert.equal(requests.length, beforeMalformed + 1, 'malformed successful replies never retry');
      for (const status of [429, 500]) {
        respond({ error: `${apiKey} ${req.user}` }, status);
        const before = requests.length;
        await assert.rejects(adapter(baseUrl)(), (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, new RegExp(String(status)));
          assert.equal((err as Error & { status: number }).status, status);
          assert.ok(!err.message.includes(apiKey));
          assert.ok(!err.message.includes(req.user));
          return true;
        });
        assert.equal(requests.length, before + 1, 'HTTP failures never retry');
      }
      stall();
      const before = requests.length;
      await assert.rejects(adapter(baseUrl, 250)(), /timeout/);
      assert.equal(requests.length, before + 1, 'timeouts abort the single request');
    });
  }
  await withLoopback(async ({ baseUrl, stall }) => {
    stall();
    await assert.rejects(anthropicProvider({ apiKey, baseUrl, timeoutMs: 60_000 }).structured({ ...req, timeoutMs: 250 }), /timeout/, 'a request may give up sooner than its provider');
  });
  sanadLog.info('test', 'provider contracts, billed empty answers, safe errors, and timeouts passed');
}

main().catch((err) => { sanadLog.error('test', 'provider contracts failed', err); process.exitCode = 1; });
