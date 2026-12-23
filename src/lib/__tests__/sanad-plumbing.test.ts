import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { anthropicProvider } from '../sanad/llm/providers/anthropic';
import { geminiCachesIdle, geminiPaidProvider } from '../sanad/llm/providers/gemini';
import { groqWhisperTranscriber } from '../sanad/llm/providers/groq-whisper';
import { getSanadLlmProviders, getSanadTranscribers } from '../sanad/llm/providers';
import { withLlmBudget, withAudioBudget } from '../sanad/llm/budgeted';
import { audioDurationBoundSeconds } from '../sanad/llm/audio-duration';
import { callStructured, providerRefusal, transcribeAudio, SanadBudgetDenied, type SanadStructuredRequest, type SanadTranscriber } from '../sanad/llm/types';
import { findTariff, llmActualMicroUsd, llmReserveMicroUsd, audioReserveMicroUsd } from '../sanad/budget/tariffs';
import { reserveBudget } from '../sanad/budget/ledger';
import { structuredJsonSchema } from '../sanad/llm/schema';
import { withLoopback } from './sanad-llm-test-server';
import { sanadLog } from '../sanad/redact';

// Only the ledger's document and transaction operations are needed by these fakes.
function ledgerFake() {
  const documents = new Map<string, Record<string, unknown>>();
  function doc(path: string) {
    return { path, collection: (name: string) => ({ doc: (id: string) => doc(`${path}/${name}/${id}`) }) };
  }
  type Ref = ReturnType<typeof doc>;
  let pause: Promise<void> | undefined;
  const db = {
    doc,
    async runTransaction<T>(callback: (tx: unknown) => Promise<T>): Promise<T> {
      const wait = pause;
      pause = undefined;
      await wait;
      const writes: (() => void)[] = [];
      const result = await callback({
        async get(ref: Ref) { return { exists: documents.has(ref.path), data: () => documents.get(ref.path) }; },
        set(ref: Ref, value: Record<string, unknown>, options?: { merge: boolean }) {
          writes.push(() => documents.set(ref.path, { ...(options?.merge ? documents.get(ref.path) : {}), ...value }));
        },
        update(ref: Ref, value: Record<string, unknown>) {
          writes.push(() => documents.set(ref.path, { ...documents.get(ref.path), ...value }));
        },
      });
      for (const write of writes) write();
      return result;
    },
  } as unknown as Firestore;
  return { db, documents, pauseNext(wait: Promise<void>) { pause = wait; } };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function oggPage(granule: number, packet: Uint8Array, flags: number, serial = 1, sequence = 0): Uint8Array {
  const segments = Math.floor(packet.length / 255) + 1;
  const result = new Uint8Array(27 + segments + packet.length);
  result.set(Buffer.from('OggS'));
  const view = new DataView(result.buffer);
  view.setBigUint64(6, BigInt(granule), true);
  view.setUint32(14, serial, true);
  view.setUint32(18, sequence, true);
  result[5] = flags;
  result[26] = segments;
  result.fill(255, 27, 27 + segments - 1);
  result[27 + segments - 1] = packet.length % 255;
  result.set(packet, 27 + segments);
  return result;
}

function opusOgg(seconds: number, preSkip = 312, size?: number, serial = 1): Uint8Array {
  const head = new Uint8Array(19);
  head.set(Buffer.from('OpusHead'));
  head[8] = 1;
  head[9] = 1;
  new DataView(head.buffer).setUint16(10, preSkip, true);
  const first = oggPage(0, head, 2, serial);
  let packetSize = 1;
  if (size !== undefined) {
    packetSize = size - first.length - 28;
    while (first.length + 27 + Math.floor(packetSize / 255) + 1 + packetSize > size) packetSize--;
  }
  const last = oggPage(seconds * 48_000 + preSkip, new Uint8Array(packetSize), 4, serial, 1);
  return Buffer.concat([first, last]);
}

function wav(seconds: number): Uint8Array {
  const result = Buffer.alloc(44 + seconds * 100);
  result.write('RIFF'); result.writeUInt32LE(result.length - 8, 4); result.write('WAVE', 8);
  result.write('fmt ', 12); result.writeUInt32LE(16, 16);
  result.writeUInt16LE(1, 20); result.writeUInt16LE(1, 22); result.writeUInt32LE(100, 24);
  result.writeUInt32LE(100, 28); result.writeUInt16LE(1, 32); result.writeUInt16LE(8, 34);
  result.write('data', 36); result.writeUInt32LE(seconds * 100, 40);
  return result;
}

const nowMs = Date.parse('2026-11-22T12:00:00Z');
const env = { NODE_ENV: 'test' };
const request: SanadStructuredRequest<unknown> = {
  label: 'snapshot', system: 'system', user: 'user', maxTokens: 100,
  schema: z.object({ ok: z.boolean() }), dataClass: 'customer',
};

async function main() {
  // The verified exploit: 300 seconds of 8 kHz mono PCM advertised as only 3 seconds.
  const forgedWav = Buffer.alloc(4_800_044);
  Buffer.from(wav(0)).copy(forgedWav);
  forgedWav.writeUInt32LE(forgedWav.length - 8, 4);
  forgedWav.writeUInt32LE(8_000, 24); forgedWav.writeUInt32LE(4_000_000, 28);
  forgedWav.writeUInt16LE(2, 32); forgedWav.writeUInt16LE(16, 34);
  forgedWav.writeUInt32LE(4_800_000, 40);
  assert.equal(audioDurationBoundSeconds(forgedWav, 'audio/wav'), null, 'inconsistent PCM byte rate is unbounded');
  let forgedCalls = 0;
  const forgedLedger = ledgerFake();
  const forgedGuard = withAudioBudget({ id: 'groq-whisper', model: 'whisper-large-v3', trainsOnInputs: false,
    async transcribe() { forgedCalls++; return { text: 'should not run', durationSeconds: 300 }; },
  }, { db: forgedLedger.db, pool: 'paid', nowMs });
  await assert.rejects(forgedGuard.transcribe({ bytes: forgedWav, mimeType: 'audio/wav', durationBoundSeconds: 3 }),
    (error: unknown) => error instanceof SanadBudgetDenied && error.reason === 'unbounded_audio');
  assert.equal(forgedCalls, 0);
  assert(![...forgedLedger.documents.keys()].some(path => path.includes('/reservations/')));
  forgedWav.writeUInt32LE(16_000, 28);
  assert.equal(audioDurationBoundSeconds(forgedWav, 'audio/wav'), 301, 'consistent header retains the full duration');
  for (const [offset, bits, value] of [[20, 16, 3], [22, 16, 0], [22, 16, 9], [24, 32, 0],
    [24, 32, 384_001], [34, 16, 12], [32, 16, 4]] as const) {
    const invalid = Buffer.from(wav(1));
    if (bits === 16) invalid.writeUInt16LE(value, offset); else invalid.writeUInt32LE(value, offset);
    assert.equal(audioDurationBoundSeconds(invalid, 'audio/wav'), null, `invalid PCM field at ${offset}: ${value}`);
  }
  for (const channels of [1, 8]) for (const sampleRate of [1, 384_000]) for (const bits of [8, 16, 24, 32]) {
    const valid = Buffer.from(wav(1)), blockAlign = channels * bits / 8;
    valid.writeUInt16LE(channels, 22); valid.writeUInt32LE(sampleRate, 24);
    valid.writeUInt32LE(sampleRate * blockAlign, 28); valid.writeUInt16LE(blockAlign, 32); valid.writeUInt16LE(bits, 34);
    assert.equal(audioDurationBoundSeconds(valid, 'audio/wav'), Math.ceil(100 / (sampleRate * blockAlign)) + 1);
  }
  console.log('✓ WAV PCM consistency is required before reserving transcription cost or calling a provider');
  assert.equal(audioDurationBoundSeconds(opusOgg(120), 'audio/ogg'), 121);
  assert.equal(audioDurationBoundSeconds(opusOgg(1.5), 'audio/ogg; codecs=opus'), 3);
  // Real WhatsApp voice notes: complete pages, no end-of-stream flag. A header alone or an open packet stays unbounded.
  const pages = [opusOgg(1).subarray(0, 47), oggPage(0, Buffer.from('OpusTags'), 0, 1, 1), oggPage(7 * 48_000 + 312, new Uint8Array(40), 0, 1, 2)];
  assert.equal(audioDurationBoundSeconds(Buffer.concat(pages), 'audio/ogg; codecs=opus'), 8, 'no end-of-stream flag');
  assert.equal(audioDurationBoundSeconds(Buffer.concat(pages.slice(0, 2)), 'audio/ogg'), null, 'headers only');
  assert.equal(audioDurationBoundSeconds(Buffer.concat(pages).subarray(0, -5), 'audio/ogg'), null, 'truncated page');
  const noHead = opusOgg(5, 0).subarray(47);
  assert.equal(audioDurationBoundSeconds(noHead, 'audio/ogg'), null);
  const identification = Buffer.alloc(30);
  identification.write('\x01vorbis'); identification[11] = 1;
  identification.writeUInt32LE(16_000, 12); identification[28] = 0x66; identification[29] = 1;
  const vendor = Buffer.from('OpusHead in a Vorbis comment');
  const comment = Buffer.alloc(7 + 4 + vendor.length + 4 + 1);
  comment.write('\x03vorbis'); comment.writeUInt32LE(vendor.length, 7); vendor.copy(comment, 11); comment[comment.length - 1] = 1;
  const vorbis = Buffer.concat([oggPage(0, identification, 2), oggPage(0, comment, 0, 1, 1), oggPage(4_800_000, Buffer.from([0]), 4, 1, 2)]);
  assert.equal(audioDurationBoundSeconds(vorbis, 'audio/ogg'), null, 'a comment cannot identify the codec');
  const primary = opusOgg(120);
  const other = opusOgg(900, 312, undefined, 2);
  const interleaved = Buffer.concat([primary.subarray(0, 47), other.subarray(0, 47), primary.subarray(47), other.subarray(47)]);
  assert.equal(audioDurationBoundSeconds(interleaved, 'audio/ogg'), 121, 'only the first logical stream supplies the granule');
  assert.equal(audioDurationBoundSeconds(Buffer.concat([primary, other]), 'audio/ogg'), null, 'chained streams are unbounded');
  const noBos = opusOgg(2); noBos[5] = 0;
  assert.equal(audioDurationBoundSeconds(noBos, 'audio/ogg'), null);
  const paddedOgg = new Uint8Array(100);
  const smallOgg = opusOgg(2);
  paddedOgg.set(smallOgg, 10);
  assert.equal(audioDurationBoundSeconds(paddedOgg.subarray(10, 10 + smallOgg.length), 'audio/ogg'), 3);
  const garbage = new Uint8Array(30_000).fill(7);
  for (const mime of ['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/m4a', 'audio/webm']) {
    assert.equal(audioDurationBoundSeconds(garbage, mime), null);
  }
  assert.equal(audioDurationBoundSeconds(opusOgg(120), 'audio/mpeg'), null);
  assert.equal(audioDurationBoundSeconds(new Uint8Array(126), 'audio/mpeg'), null);
  for (const granule of [BigInt(-1), BigInt(Number.MAX_SAFE_INTEGER) + BigInt(1), BigInt(1)]) {
    const invalid = opusOgg(1);
    new DataView(invalid.buffer, invalid.byteOffset, invalid.byteLength).setBigUint64(invalid.length - 29 + 6, granule, true);
    assert.equal(audioDurationBoundSeconds(invalid, 'audio/ogg'), null, 'invalid sample counts are unbounded');
  }
  assert.equal(audioDurationBoundSeconds(opusOgg(1).subarray(0, 60), 'audio/ogg'), null, 'truncated pages are unbounded');
  for (const mime of ['audio/wav', 'audio/x-wav', 'audio/wave']) assert.equal(audioDurationBoundSeconds(wav(300), mime), 301);
  const zeroRate = wav(300); new DataView(zeroRate.buffer, zeroRate.byteOffset).setUint32(28, 0, true);
  assert.equal(audioDurationBoundSeconds(zeroRate, 'audio/wav'), null);
  for (const [official, create] of [
    ['https://api.anthropic.com', (baseUrl: string) => anthropicProvider({ apiKey: 'test-only', baseUrl })],
    ['https://generativelanguage.googleapis.com', (baseUrl: string) => geminiPaidProvider({ apiKey: 'test-only', baseUrl, model: 'gemini-flash-latest', paidConfirmed: true })],
    ['https://api.groq.com', (baseUrl: string) => groqWhisperTranscriber({ apiKey: 'test-only', baseUrl })],
  ] as const) {
    assert.equal(create(official).testOnly, false);
    for (const base of ['https://example.com', `${official}.example.com`, official.replace('https:', 'http:'), `${official}:8443`, `${official}/proxy`, 'file:///tmp/socket']) {
      assert.throws(() => create(base), /endpoint/, 'untrusted bases are rejected at construction');
    }
    for (const base of ['http://127.0.0.1:1234', 'https://localhost:4567', 'http://[::1]:1234']) {
      const provider = create(base);
      assert.equal(provider.testOnly, true);
      for (const dataClass of ['public', 'customer'] as const) {
        assert.equal(providerRefusal(provider, dataClass, { NODE_ENV: 'production' }), 'test provider in production');
      }
    }
  }

  let calls = 0;
  const raw = { id: 'anthropic', model: 'claude-haiku-5-5', trainsOnInputs: false,
    async structured() { calls++; return { json: { ok: true } }; } };
  const rawAudio: SanadTranscriber = { id: 'groq-whisper', model: 'whisper-large-v3', trainsOnInputs: false,
    async transcribe() { calls++; return { text: 'test', durationSeconds: null }; } };
  for (const dataClass of ['public', 'customer'] as const) {
    assert.equal(providerRefusal(raw, dataClass, env), 'provider is not budgeted');
    assert.equal((await callStructured([raw], { ...request, dataClass }, env)).error, 'no_provider');
  }
  assert.equal((await transcribeAudio([rawAudio], { bytes: new Uint8Array(1), mimeType: 'audio/ogg', durationBoundSeconds: 3 }, env)).error, 'no_provider');
  assert.equal(calls, 0);
  const closed = ledgerFake();
  const closedBudget = { db: closed.db, pool: 'paid' as const, nowMs, caps: { total: 0, freePool: 0, anchorDay: 1 } };
  const providers = getSanadLlmProviders({ SANAD_ANTHROPIC_API_KEY: 'test-only', SANAD_GEMINI_API_KEY: 'test-only', SANAD_GEMINI_PAID: 'true' }, closedBudget);
  const audio = getSanadTranscribers({ SANAD_GROQ_API_KEY: 'test-only' }, closedBudget);
  assert.ok([...providers, ...audio].every((provider) => provider.budgeted === true));
  assert.equal((await callStructured(providers, request, env)).error, 'budget_exhausted');
  assert.equal((await transcribeAudio(audio, { bytes: new Uint8Array(1), mimeType: 'audio/ogg', durationBoundSeconds: 3 }, env)).error, 'budget_exhausted');
  const unknown = getSanadLlmProviders({ SANAD_GEMINI_API_KEY: 'test-only', SANAD_GEMINI_PAID: 'true', SANAD_GEMINI_MODEL: 'gemini-unpriced-flash-v999' }, closedBudget);
  assert.equal((await callStructured(unknown, request, env)).error, 'budget_exhausted');
  assert.equal(findTariff('gemini-paid', 'gemini-unpriced-flash-v999', nowMs), null);
  assert.equal(findTariff('gemini-paid', 'gemini-flash-latest\n', nowMs), null);
  for (const model of ['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.6-flash']) assert.ok(findTariff('gemini-paid', model, nowMs));

  const llm = ledgerFake();
  const options = { db: llm.db, pool: 'paid' as const, nowMs };
  const gate = deferred();
  llm.pauseNext(gate.promise);
  const mutableShape = { ok: z.boolean() as z.ZodTypeAny };
  const mutable = { ...request, schema: z.object(mutableShape), images: [{ mimeType: 'image/png' as const, base64: 'original' }] };
  const expectedSchema = JSON.parse(JSON.stringify(structuredJsonSchema(mutable)));
  const tariff = findTariff(raw.id, raw.model, nowMs);
  assert.ok(tariff?.kind === 'llm');
  const expected = llmReserveMicroUsd(mutable, tariff);
  const wrapped = withLlmBudget({ ...raw, async structured(snapshot) {
    assert.equal(snapshot.user, 'user');
    assert.equal(snapshot.system, 'system');
    assert.equal(snapshot.maxTokens, 100);
    assert.deepEqual(snapshot.images, [{ mimeType: 'image/png', base64: 'original' }]);
    assert.deepEqual(snapshot.jsonSchema, expectedSchema);
    const reservation = [...llm.documents.entries()].find(([path]) => path.includes('/reservations/'))![1];
    assert.equal(reservation.amount, expected);
    return { json: { ok: true } };
  } }, options);
  const pending = wrapped.structured(mutable);
  mutable.user = 'changed'.repeat(1000);
  mutable.system = 'changed';
  mutable.maxTokens = 1_000_000;
  mutable.images[0].base64 = 'changed';
  mutable.images.push({ mimeType: 'image/png', base64: 'extra' });
  mutableShape.ok = z.string().describe('changed'.repeat(1000));
  gate.resolve();
  await pending;

  const unboundedLedger = ledgerFake();
  let unboundedCalls = 0;
  const guardedAudio = withAudioBudget({ ...rawAudio, async transcribe() {
    unboundedCalls++; return { text: 'unsafe', durationSeconds: 1 };
  } }, { ...options, db: unboundedLedger.db });
  for (const mimeType of ['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/m4a', 'audio/webm', 'audio/wav']) {
    const result = await transcribeAudio([guardedAudio], { bytes: garbage, mimeType, durationBoundSeconds: 300 }, env);
    assert.equal(result.error, 'budget_exhausted');
    assert.equal(result.attempts[0].outcome, 'budget');
  }
  assert.equal(unboundedCalls, 0);
  assert.equal(unboundedLedger.documents.size, 0, 'unbounded audio never reserves');

  const sound = ledgerFake();
  const soundGate = deferred();
  sound.pauseNext(soundGate.promise);
  const bytes = wav(300);
  const originalBytes = Uint8Array.from(bytes);
  const audioRequest = { bytes, mimeType: 'audio/wav', durationBoundSeconds: 3 };
  const audioTariff = findTariff(rawAudio.id, rawAudio.model, nowMs);
  assert.ok(audioTariff?.kind === 'audio');
  const pendingAudio = withAudioBudget({ ...rawAudio, async transcribe(snapshot) {
    assert.equal(snapshot.durationBoundSeconds, 3);
    assert.equal(snapshot.mimeType, 'audio/wav');
    assert.equal(snapshot.bytes.byteLength, 30_044);
    assert.deepEqual(snapshot.bytes, originalBytes);
    assert.notEqual(snapshot.bytes, bytes);
    const reservation = [...sound.documents.entries()].find(([path]) => path.includes('/reservations/'))![1];
    assert.equal(reservation.amount, audioReserveMicroUsd(301, audioTariff));
    return { text: 'test', durationSeconds: null };
  } }, { ...options, db: sound.db }).transcribe(audioRequest);
  bytes.fill(9);
  audioRequest.bytes = new Uint8Array(1);
  audioRequest.mimeType = 'audio/wav';
  audioRequest.durationBoundSeconds = 1000;
  soundGate.resolve();
  await pendingAudio;
  const audioState = [...sound.documents.entries()].find(([path]) => !path.includes('/reservations/'))![1];
  assert.equal(audioState.spent, audioReserveMicroUsd(301, audioTariff), 'missing duration retains the whole reservation');

  const quietSound = ledgerFake();
  await withAudioBudget({ ...rawAudio, async transcribe(snapshot) {
    assert.equal(snapshot.bytes.byteLength, 30_000);
    const reservation = [...quietSound.documents.entries()].find(([path]) => path.includes('/reservations/'))![1];
    assert.ok(Number(reservation.amount) >= audioReserveMicroUsd(121, audioTariff)!);
    return { text: 'test', durationSeconds: 120 };
  } }, { ...options, db: quietSound.db }).transcribe({ bytes: opusOgg(120, 312, 30_000), mimeType: 'audio/ogg; codecs=opus', durationBoundSeconds: 1 });

  const thresholds = ledgerFake();
  const warnings: unknown[] = [];
  const originalWarn = sanadLog.warn;
  sanadLog.warn = (_tag, _message, detail) => { warnings.push(detail); };
  try {
    const decision = await reserveBudget(thresholds.db, { api: 'llm', pool: 'paid', amount: 90, attemptId: 'both', nowMs,
      caps: { total: 100, freePool: 30, anchorDay: 1 } });
    assert.deepEqual(decision.crossed, [0.5, 0.8]);
    const alerts = [...thresholds.documents.entries()].filter(([path]) => path.startsWith('sanad_alerts/')).map(([, value]) => value.threshold);
    assert.deepEqual(alerts, [0.5, 0.8]);
    assert.deepEqual(warnings.map((value) => (value as { threshold: number }).threshold), [0.5, 0.8]);
  } finally { sanadLog.warn = originalWarn; }
  sanadLog.info('test', 'duration bounds, fail-closed audio, detached snapshots, settlement and alerts passed');
  for (const create of [
    (baseUrl: string) => anthropicProvider({ apiKey: 'loopback', baseUrl }),
    (baseUrl: string) => geminiPaidProvider({ apiKey: 'loopback', baseUrl, model: 'gemini-flash-latest', paidConfirmed: true }),
  ]) {
    await withLoopback(async ({ baseUrl, respond, requests }) => {
      const ledger = ledgerFake();
      const schemaGate = deferred();
      ledger.pauseNext(schemaGate.promise);
      const shape = { ok: z.boolean() as z.ZodTypeAny };
      const mutableSchema = { ...request, schema: z.object(shape) };
      const pricedSchema = JSON.parse(JSON.stringify(structuredJsonSchema(mutableSchema)));
      const provider = create(baseUrl);
      const price = findTariff(provider.id, provider.model, nowMs);
      assert.ok(price?.kind === 'llm');
      const pricedAmount = llmReserveMicroUsd(mutableSchema, price);
      respond({});
      const pendingSchema = withLlmBudget(provider, { ...options, db: ledger.db }).structured(mutableSchema);
      shape.ok = z.string().describe('changed'.repeat(1000));
      schemaGate.resolve();
      await pendingSchema;
      const body = JSON.parse(requests[0].body);
      const sentSchema = provider.id === 'anthropic' ? body.tools[0].input_schema
        : JSON.parse(body.systemInstruction.parts[0].text.split('JSON Schema:\n')[1]);
      assert.deepEqual(sentSchema, pricedSchema);
      const reservation = [...ledger.documents.entries()].find(([path]) => path.includes('/reservations/'))![1];
      assert.equal(reservation.amount, pricedAmount);
    });
  }

  // Prompt caching stays inside one reservation per request, the refused cached call included, and its cost lands in the ledger.
  await withLoopback(async ({ baseUrl, handle, requests }) => {
    const ledger = ledgerFake();
    const provider = withLlmBudget(geminiPaidProvider({ apiKey: 'loopback', baseUrl, model: 'gemini-flash-latest', paidConfirmed: true }), { ...options, db: ledger.db });
    let gone = false;
    handle((wire) => {
      if (wire.url.endsWith('/cachedContents')) return { body: { name: 'cachedContents/c1', usageMetadata: { totalTokenCount: 4161 } } };
      const cached = !!JSON.parse(wire.body).cachedContent;
      if (cached && gone) return { body: {}, status: 403 };
      return { body: { candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
        usageMetadata: { promptTokenCount: 4206, candidatesTokenCount: 300, ...(cached ? { cachedContentTokenCount: 4161 } : {}) } } };
    });
    const price = findTariff('gemini-paid', 'gemini-flash-latest', nowMs);
    assert.ok(price?.kind === 'llm');
    const base = { provider: 'gemini-paid', model: 'gemini-flash-latest', inputTokens: 4206, outputTokens: 300 };
    const starts = { ...base, inputTokens: 4206 + 4206 + 16, outputTokens: 316, cachedInputTokens: 4206, cacheWriteTokens: 4206, cacheTokenHours: 4206 };
    let spent = 0, calls = 0;
    for (const [usage, wires] of [[base, 1], [starts, 3], [{ ...base, cachedInputTokens: 4161 }, 1], [base, 2]] as const) {
      gone = wires === 2;
      const before = requests.length;
      const answer = await provider.structured({ ...request, system: 's'.repeat(14_000), cacheSystem: true });
      await geminiCachesIdle();
      assert.deepEqual(answer?.usage, usage);
      assert.equal(requests.length - before, wires);
      spent += llmActualMicroUsd(usage, price)!; calls++;
      const documents = [...ledger.documents.entries()];
      const state = documents.find(([path]) => !path.includes('/reservations/'))![1];
      assert.equal(documents.filter(([path]) => path.includes('/reservations/')).length, calls, 'one reservation per request');
      assert.equal(state.spent, spent); assert.equal(state.reserved, 0);
    }
  });

  sanadLog.info('test', 'provider endpoints, budget enforcement, immutable reservations and both alerts passed');
}

main().catch((err) => { sanadLog.error('test', 'plumbing regressions failed', err); process.exitCode = 1; });
