import './sanad-test-guard';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { isLoopbackUrl } from './sanad-test-guard';
import { callStructured, transcribeAudio, type SanadStructuredRequest, type SanadTranscriber } from '../sanad/llm/types';
import { fakeProvider, THROW } from '../sanad/llm/fake';
import { withLlmBudget, withAudioBudget } from '../sanad/llm/budgeted';
import { SanadProviderHttpError } from '../sanad/llm/providers/http';
import { findTariff, llmReserveMicroUsd, llmActualMicroUsd, audioReserveMicroUsd, audioActualMicroUsd } from '../sanad/budget/tariffs';
import { periodKey } from '../sanad/budget/ledger';
import { sanadLog } from '../sanad/redact';

const env = { NODE_ENV: 'test' };
const req: SanadStructuredRequest<{ a: number }> = {
  label: 'budget', system: 's', user: 'u', schema: z.object({ a: z.number() }), dataClass: 'customer', maxTokens: 100,
};
const audioBytes = Buffer.alloc(344);
audioBytes.write('RIFF'); audioBytes.writeUInt32LE(336, 4); audioBytes.write('WAVE', 8);
audioBytes.write('fmt ', 12); audioBytes.writeUInt32LE(16, 16);
audioBytes.writeUInt16LE(1, 20); audioBytes.writeUInt16LE(1, 22); audioBytes.writeUInt32LE(100, 24);
audioBytes.writeUInt32LE(100, 28); audioBytes.writeUInt16LE(1, 32); audioBytes.writeUInt16LE(8, 34);
audioBytes.write('data', 36); audioBytes.writeUInt32LE(300, 40);
const audio = { bytes: audioBytes, mimeType: 'audio/wav', durationBoundSeconds: 3 };
const llmFake = (reply: unknown = { a: 1 }) => fakeProvider(reply, { id: 'anthropic', model: 'claude-haiku-5-5' });

/** Hold successful providers until every caller has either reserved or been denied.
 * Settlement refunds cannot change how much fits in this reservation wave. */
async function reservationWave<T>(run: (providerEntered: () => Promise<void>) => Promise<T>, denied: (value: T) => boolean) {
  let decisions = 0;
  let release!: () => void;
  const settled = new Promise<void>(resolve => { release = resolve; });
  const decided = () => { if (++decisions === 20) release(); };
  return Promise.all(Array.from({ length: 20 }, () => run(async () => { decided(); await settled; })
    .then(value => { if (denied(value)) decided(); return value; })));
}

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    sanadLog.info('test', 'skipped: FIRESTORE_EMULATOR_HOST not set (run npm run test:emu)');
    return;
  }
  assert.ok(isLoopbackUrl(`http://${process.env.FIRESTORE_EMULATOR_HOST}`), 'only a loopback emulator is permitted');
  const app = initializeApp({ projectId: 'demo-sanad' }, `sanad-emu-llm-budget-${Date.now()}`);
  const db = getFirestore(app);
  const at = (month: string) => Date.parse(`${month}-22T10:00:00+02:00`);
  const nowMs = at('2026-11');
  const haiku = findTariff('anthropic', 'claude-haiku-5-5', nowMs);
  const groq = findTariff('groq-whisper', 'whisper-large-v3', nowMs);
  assert.ok(haiku?.kind === 'llm' && groq?.kind === 'audio');
  const reserved = llmReserveMicroUsd(req, haiku)!;
  const actual = llmActualMicroUsd({ provider: 'anthropic', model: 'claude-haiku-5-5', inputTokens: 2, outputTokens: 100 }, haiku)!;
  const audioReserved = audioReserveMicroUsd(4, groq)!;
  const audioActual = audioActualMicroUsd(3, groq)!;
  const ledgerRef = (time: number) => db.doc(`sanad_budget/llm_${periodKey(time, 1)}`);
  async function assertAlerts(time: number) {
    const period = periodKey(time, 1);
    const alerts = (await db.collection('sanad_alerts').get()).docs.filter((doc) => doc.id.startsWith(`budget_llm_${period}_`));
    assert.equal(alerts.length, 2, 'each threshold has exactly one alert document');
    assert.deepEqual(alerts.map((doc) => doc.data().threshold).sort(), [0.5, 0.8]);
    for (const doc of alerts) {
      const data = doc.data();
      assert.equal(data.api, 'llm');
      assert.equal(data.period, period);
      assert.ok(data.usedShare >= data.threshold);
      assert.ok(data.at);
    }
  }
  try {
    // Isolated periods make repeated emulator runs independent of other budget suites.
    for (const month of ['2026-11', '2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05', '2027-06']) {
      const time = at(month);
      await db.recursiveDelete(ledgerRef(time));
      for (const threshold of [50, 80]) await db.doc(`sanad_alerts/budget_llm_${periodKey(time, 1)}_${threshold}`).delete();
    }

    const caps = { total: reserved * 12, freePool: reserved * 3, anchorDay: 1 };
    const fake = llmFake();
    const free = withLlmBudget(fake, { db, pool: 'free', nowMs, caps });
    const race = await reservationWave(wait => callStructured([withLlmBudget({ ...fake,
      async structured(input) { await wait(); return fake.structured(input); },
    }, { db, pool: 'free', nowMs, caps })], req, env), result => result.value === null);
    const successes = race.filter((r) => r.value !== null).length;
    assert.equal(successes, 3, 'exactly three worst-case reservations fit before any refunds');
    assert.equal(fake.calls.length, successes, 'denials never call the provider');
    assert.ok(race.some((r) => r.error === 'budget_exhausted'));
    for (const r of race.filter((r) => r.value === null)) {
      assert.equal(r.error, 'budget_exhausted');
      assert.deepEqual(r.attempts.map((a) => a.outcome), ['budget']);
    }
    let state = (await ledgerRef(nowMs).get()).data()!;
    assert.equal(state.reserved, 0);
    assert.equal(state.spent, race.reduce((sum, r) => sum + r.usage.reduce((cost, usage) => cost + llmActualMicroUsd(usage, haiku)!, 0), 0));
    assert.equal(state.spent, successes * actual);
    // Sequential calls can use the headroom returned by actual-usage settlement.
    for (let i = 0; i < 20; i++) if ((await callStructured([free], req, env)).error === 'budget_exhausted') break;
    const before = fake.calls.length;
    assert.equal((await callStructured([free], req, env)).error, 'budget_exhausted');
    assert.equal(fake.calls.length, before);
    const paid = withLlmBudget(fake, { db, pool: 'paid', nowMs, caps });
    assert.deepEqual((await callStructured([paid], req, env)).value, { a: 1 }, 'paid work can use the remaining total');
    state = (await ledgerRef(nowMs).get()).data()!;
    assert.equal(state.spent, fake.calls.length * actual);
    assert.ok(state.freeUsed <= caps.freePool && state.spent <= caps.total);
    const reservations = await ledgerRef(nowMs).collection('reservations').get();
    assert.equal(reservations.size, fake.calls.length, 'each attempt has a fresh reservation');
    assert.ok(reservations.docs.every((doc) => doc.data().state === 'settled'));

    // With ample room in both pools, contention must not escape as an unavailable response.
    const affordableTime = at('2027-06'), affordableFake = llmFake();
    const affordableCaps = { total: reserved * 40, freePool: reserved * 20, anchorDay: 1 };
    const affordable = await Promise.all(Array.from({ length: 20 }, (_, i) => callStructured([
      withLlmBudget(affordableFake, { db, pool: i < 10 ? 'free' : 'paid', nowMs: affordableTime, caps: affordableCaps }),
    ], req, env)));
    assert(affordable.every(result => result.value?.a === 1 && result.error === undefined), 'all affordable calls reach the provider');
    assert.equal(affordableFake.calls.length, 20);
    const affordableState = (await ledgerRef(affordableTime).get()).data()!;
    assert.equal(affordableState.reserved, 0); assert.equal(affordableState.spent, 20 * actual);
    assert.equal(affordableState.freeUsed, 10 * actual);
    assert(affordableState.spent <= affordableCaps.total && affordableState.freeUsed <= affordableCaps.freePool);

    const ambiguousTime = at('2026-12');
    const ambiguousOpts = { db, pool: 'paid' as const, nowMs: ambiguousTime, caps: { total: reserved * 10, freePool: reserved * 10, anchorDay: 1 } };
    assert.equal((await callStructured([withLlmBudget(llmFake(THROW), ambiguousOpts)], req, env)).error, 'unavailable');
    assert.equal((await ledgerRef(ambiguousTime).get()).data()!.spent, reserved, 'throwing attempt spends its whole reservation');
    const missingUsage = { ...llmFake(), async structured() { return { json: { a: 1 } }; } };
    await callStructured([withLlmBudget(missingUsage, ambiguousOpts)], req, env);
    assert.equal((await ledgerRef(ambiguousTime).get()).data()!.spent, 2 * reserved, 'missing usage is ambiguous');
    const billedEmpty = { ...llmFake(), async structured() {
      return { json: undefined, noAnswer: true as const, usage: { provider: 'anthropic', model: 'claude-haiku-5-5', inputTokens: 2, outputTokens: 100 } };
    } };
    const empty = await callStructured([withLlmBudget(billedEmpty, ambiguousOpts)], req, env);
    assert.equal(empty.attempts[0].outcome, 'null');
    assert.equal(empty.usage.length, 1);
    assert.equal((await ledgerRef(ambiguousTime).get()).data()!.spent, 2 * reserved + actual);

    const generatedThenFailed = llmFake();
    const serverError = { ...generatedThenFailed, async structured(input: SanadStructuredRequest<unknown>) {
      await generatedThenFailed.structured(input);
      throw new SanadProviderHttpError(500);
    } };
    assert.equal((await callStructured([withLlmBudget(serverError, ambiguousOpts)], req, env)).error, 'unavailable');
    assert.equal(generatedThenFailed.calls.length, 1, 'fake generation completes before the server error');
    state = (await ledgerRef(ambiguousTime).get()).data()!;
    assert.equal(state.reserved, 0);
    assert.equal(state.spent, 3 * reserved + actual, 'generation followed by HTTP 500 retains its reservation as spend');

    // Both failures and fallbacks are separate billable attempts.
    const fallbackTime = at('2027-02');
    const fallbackOpts = { db, pool: 'paid' as const, nowMs: fallbackTime, caps: { total: reserved * 20, freePool: reserved * 20, anchorDay: 1 } };
    const fallback = await callStructured([withLlmBudget(llmFake(THROW), fallbackOpts), withLlmBudget(llmFake(), fallbackOpts)], req, env);
    assert.deepEqual(fallback.attempts.map((a) => a.outcome), ['threw', 'ok']);
    assert.equal((await ledgerRef(fallbackTime).get()).data()!.spent, reserved + actual);
    for (let i = 0; i < 50; i++) {
      if ((await callStructured([withLlmBudget(llmFake(), fallbackOpts)], req, env)).error === 'budget_exhausted') break;
    }
    await assertAlerts(fallbackTime);

    let audioCalls = 0;
    const transcriber: SanadTranscriber = {
      id: 'groq-whisper', model: 'whisper-large-v3', trainsOnInputs: false, testOnly: true,
      async transcribe() { audioCalls++; return { text: 'hello', durationSeconds: 3 }; },
    };
    const audioTime = at('2027-01');
    const audioCaps = { total: 10 * audioReserved, freePool: 3 * audioReserved, anchorDay: 1 };
    const audioFree = withAudioBudget(transcriber, { db, pool: 'free', nowMs: audioTime, caps: audioCaps });
    const audioRace = await reservationWave(wait => transcribeAudio([withAudioBudget({ ...transcriber,
      async transcribe(input) { await wait(); return transcriber.transcribe(input); },
    }, { db, pool: 'free', nowMs: audioTime, caps: audioCaps })], audio, env), result => result.text === null);
    const audioSuccesses = audioRace.filter((r) => r.text !== null).length;
    assert.equal(audioSuccesses, 3, 'audio races also reserve before any settlement refunds');
    assert.equal(audioCalls, audioSuccesses);
    for (const r of audioRace.filter((r) => r.text === null)) assert.equal(r.error, 'budget_exhausted');
    state = (await ledgerRef(audioTime).get()).data()!;
    assert.equal(state.reserved, 0);
    assert.equal(state.spent, audioSuccesses * audioActual);
    for (let i = 0; i < 3; i++) await transcribeAudio([audioFree], audio, env);
    const beforeAudio = audioCalls;
    assert.equal((await transcribeAudio([audioFree], audio, env)).error, 'budget_exhausted');
    assert.equal(audioCalls, beforeAudio);
    const audioPaid = withAudioBudget(transcriber, { db, pool: 'paid', nowMs: audioTime, caps: audioCaps });
    assert.equal((await transcribeAudio([audioPaid], audio, env)).text, 'hello');
    for (let i = 0; i < 10; i++) await transcribeAudio([audioPaid], audio, env);
    state = (await ledgerRef(audioTime).get()).data()!;
    assert.equal(state.spent, audioCaps.total);
    assert.equal(state.spent, audioCalls * audioActual);
    assert.equal(state.freeUsed, audioCaps.freePool);
    assert.equal(state.reserved, 0);
    await assertAlerts(audioTime);

    const audioAmbiguousTime = at('2027-03');
    const audioOpts = { db, pool: 'paid' as const, nowMs: audioAmbiguousTime, caps: audioCaps };
    const audioThrow = { ...transcriber, async transcribe() { throw new Error('test outage'); } };
    await transcribeAudio([withAudioBudget(audioThrow, audioOpts)], audio, env);
    const audioUnknown = { ...transcriber, async transcribe() { return { text: 'unknown duration', durationSeconds: null }; } };
    await transcribeAudio([withAudioBudget(audioUnknown, audioOpts)], audio, env);
    await transcribeAudio([withAudioBudget({ ...transcriber, async transcribe() { return null; } }, audioOpts)], audio, env);
    const audioServerError = { ...transcriber, async transcribe() {
      await transcriber.transcribe(audio);
      throw new SanadProviderHttpError(500);
    } };
    await transcribeAudio([withAudioBudget(audioServerError, audioOpts)], audio, env);
    state = (await ledgerRef(audioAmbiguousTime).get()).data()!;
    assert.equal(state.reserved, 0);
    assert.equal(state.spent, 4 * audioReserved, 'thrown, missing duration, empty audio, and HTTP 500 all retain reservations');

    const sharedTime = at('2027-04');
    const sharedOpts = { db, pool: 'paid' as const, nowMs: sharedTime, caps: { total: audioReserved, freePool: audioReserved, anchorDay: 1 } };
    await transcribeAudio([withAudioBudget(transcriber, sharedOpts)], audio, env);
    const blockedLlm = llmFake();
    assert.equal((await callStructured([withLlmBudget(blockedLlm, sharedOpts)], req, env)).error, 'budget_exhausted', 'audio and LLM share one cap');
    assert.equal(blockedLlm.calls.length, 0);

    // Caller mutations while the reservation awaits Firestore must not change billable PDF input.
    const documentTime = at('2027-05');
    let started!: () => void; let resume!: () => void;
    const suspended = new Promise<void>((resolve) => { started = resolve; });
    const allowed = new Promise<void>((resolve) => { resume = resolve; });
    const delayedDb = Object.create(db) as Firestore;
    delayedDb.runTransaction = (async (...args: Parameters<Firestore['runTransaction']>) => {
      started(); await allowed; return db.runTransaction(...args);
    }) as Firestore['runTransaction'];
    const mutable: SanadStructuredRequest<{ a: number }> = { ...req,
      documents: [{ mimeType: 'application/pdf', base64: 'original-pdf', pages: 2 }] };
    const originalDocuments = mutable.documents!.map((document) => ({ ...document }));
    const documentReserve = llmReserveMicroUsd(mutable, haiku)!;
    const documentFake = llmFake();
    const pending = callStructured([withLlmBudget(documentFake, { db: delayedDb, pool: 'paid', nowMs: documentTime })], mutable, env);
    try {
      await suspended;
      mutable.documents![0].base64 = 'changed-pdf'; mutable.documents![0].pages = 4;
      mutable.documents!.push({ mimeType: 'application/pdf', base64: 'extra-pdf', pages: 4 });
    } finally { resume(); }
    assert.deepEqual((await pending).value, { a: 1 });
    assert.deepEqual(documentFake.calls[0].documents, originalDocuments);
    const documentReservations = await ledgerRef(documentTime).collection('reservations').get();
    assert.equal(documentReservations.docs[0].data().amount, documentReserve);
    sanadLog.info('test', 'concurrent LLM/audio caps, settlement, ambiguous spend, shared pools, and alerts passed');
  } finally {
    await deleteApp(app);
  }
}

main().catch((err) => { sanadLog.error('test', 'emulator LLM budget failed', err); process.exitCode = 1; });
