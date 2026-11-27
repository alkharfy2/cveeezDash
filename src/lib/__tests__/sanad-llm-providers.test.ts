import './sanad-test-guard';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { anthropicProvider } from '../sanad/llm/providers/anthropic';
import { geminiPaidProvider, GEMINI_THINKING_BUDGET } from '../sanad/llm/providers/gemini';
import { groqWhisperTranscriber } from '../sanad/llm/providers/groq-whisper';
import { callStructured, type SanadStructuredRequest } from '../sanad/llm/types';
import { structuredJsonSchema } from '../sanad/llm/schema';
import { SanadProviderHttpError, SanadProviderParseError } from '../sanad/llm/providers/http';
import { unbilledRefusal } from '../sanad/llm/budgeted';
import { sanadLog } from '../sanad/redact';
import { withLoopback } from './sanad-llm-test-server';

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

async function main() {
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
    assert.deepEqual(body.systemInstruction, { parts: [{ text: req.system + '\n\nAnswer with JSON only, matching this JSON Schema:\n' + JSON.stringify(structuredJsonSchema(req)) }] });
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
  sanadLog.info('test', 'provider contracts, billed empty answers, safe errors, and timeouts passed');
}

main().catch((err) => { sanadLog.error('test', 'provider contracts failed', err); process.exitCode = 1; });
