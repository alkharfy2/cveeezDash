import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { anthropicProvider } from '../sanad/llm/providers/anthropic';
import { geminiPaidProvider } from '../sanad/llm/providers/gemini';
import { groqWhisperTranscriber } from '../sanad/llm/providers/groq-whisper';
import { getSanadLlmProviders, getSanadTranscribers } from '../sanad/llm/providers';
import { withLlmBudget, withAudioBudget } from '../sanad/llm/budgeted';
import { callStructured, providerRefusal, transcribeAudio, type SanadStructuredRequest, type SanadTranscriber } from '../sanad/llm/types';
import { findTariff, llmReserveMicroUsd, audioReserveMicroUsd } from '../sanad/budget/tariffs';
import { reserveBudget } from '../sanad/budget/ledger';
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

const nowMs = Date.parse('2026-11-22T12:00:00Z');
const env = { NODE_ENV: 'test' };
const request: SanadStructuredRequest<unknown> = {
  label: 'snapshot', system: 'system', user: 'user', maxTokens: 100,
  schema: z.object({ ok: z.boolean() }), dataClass: 'customer',
};

async function main() {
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
  const mutable = { ...request, images: [{ mimeType: 'image/png' as const, base64: 'original' }] };
  const tariff = findTariff(raw.id, raw.model, nowMs);
  assert.ok(tariff?.kind === 'llm');
  const expected = llmReserveMicroUsd(mutable, tariff);
  const wrapped = withLlmBudget({ ...raw, async structured(snapshot) {
    assert.equal(snapshot.user, 'user');
    assert.equal(snapshot.system, 'system');
    assert.equal(snapshot.maxTokens, 100);
    assert.deepEqual(snapshot.images, [{ mimeType: 'image/png', base64: 'original' }]);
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
  gate.resolve();
  await pending;

  const sound = ledgerFake();
  const soundGate = deferred();
  sound.pauseNext(soundGate.promise);
  const bytes = new Uint8Array(60 * 4000 / 8).fill(7);
  const audioRequest = { bytes, mimeType: 'audio/ogg', durationBoundSeconds: 3 };
  const audioTariff = findTariff(rawAudio.id, rawAudio.model, nowMs);
  assert.ok(audioTariff?.kind === 'audio');
  const pendingAudio = withAudioBudget({ ...rawAudio, async transcribe(snapshot) {
    assert.equal(snapshot.durationBoundSeconds, 3);
    assert.equal(snapshot.mimeType, 'audio/ogg');
    assert.equal(snapshot.bytes.byteLength, 30_000);
    assert.ok(snapshot.bytes.every((byte) => byte === 7));
    assert.notEqual(snapshot.bytes, bytes);
    const reservation = [...sound.documents.entries()].find(([path]) => path.includes('/reservations/'))![1];
    assert.ok(Number(reservation.amount) >= audioReserveMicroUsd(60, audioTariff)!);
    return { text: 'test', durationSeconds: null };
  } }, { ...options, db: sound.db }).transcribe(audioRequest);
  bytes.fill(9);
  audioRequest.bytes = new Uint8Array(1);
  audioRequest.mimeType = 'audio/wav';
  audioRequest.durationBoundSeconds = 1000;
  soundGate.resolve();
  await pendingAudio;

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
  sanadLog.info('test', 'provider endpoints, budget enforcement, immutable reservations and both alerts passed');
}

main().catch((err) => { sanadLog.error('test', 'plumbing regressions failed', err); process.exitCode = 1; });
