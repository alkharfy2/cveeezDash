import './sanad-test-guard';
import assert from 'node:assert/strict';
import { z } from 'zod';
import type { Firestore } from 'firebase-admin/firestore';
import { callStructured, SanadBudgetDenied, type SanadStructuredRequest } from '../sanad/llm/types';
import { fakeProvider, NO_ANSWER } from '../sanad/llm/fake';
import { findTariff, llmReserveMicroUsd, type LlmTariff } from '../sanad/budget/tariffs';
import { withLlmBudget } from '../sanad/llm/budgeted';
import { sanadLog } from '../sanad/redact';

async function main() {
  const req: SanadStructuredRequest<{ a: number }> = {
    label: 'documents', system: 'test', user: 'test', schema: z.object({ a: z.number() }), dataClass: 'public', maxTokens: 100,
    documents: [{ mimeType: 'application/pdf', base64: 'cGRm', pages: 2 }],
  };
  const env = { NODE_ENV: 'test' };
  const training = fakeProvider({ a: 1 }, { trainsOnInputs: true });
  const safe = fakeProvider({ a: 2 });
  assert.equal((await callStructured([training], req, env)).error, 'no_provider');
  assert.deepEqual((await callStructured([training, safe], req, env)).value, { a: 2 });
  const empty = fakeProvider(NO_ANSWER);
  assert.deepEqual((await callStructured([empty, training, safe], req, env)).value, { a: 2 });
  assert.equal(training.calls.length, 0, 'document privacy holds on fallback');
  const invalid = [req.documents!.concat(req.documents!), ...[0, 5, 1.5].map((pages) => [{ ...req.documents![0], pages }])];
  const before = safe.calls.length;
  for (const documents of invalid) {
    const result = await callStructured([safe], { ...req, documents }, env);
    assert.equal(result.error, 'invalid_request'); assert.deepEqual(result.attempts, []);
  }
  assert.equal(safe.calls.length, before);
  for (const [provider, model, bound] of [['anthropic', 'claude-haiku-5-5', 6000], ['gemini-paid', 'gemini-flash-latest', 3000]] as const) {
    const tariff = findTariff(provider, model, Date.parse('2026-11-22')) as LlmTariff;
    assert.equal(tariff.pdfPageTokenBound, bound);
    const textCost = llmReserveMicroUsd({ ...req, documents: [] }, tariff)!;
    for (const pages of [1, 2, 4]) {
      assert.equal(llmReserveMicroUsd({ ...req, documents: [{ ...req.documents![0], pages }] }, tariff)! - textCost,
        pages * bound * tariff.inMicroUsdPerMTok / 1_000_000);
    }
    for (const missing of [undefined, 0, NaN, Infinity, -1]) {
      assert.equal(llmReserveMicroUsd(req, { ...tariff, pdfPageTokenBound: missing } as LlmTariff), null);
    }
  }
  const tariff = findTariff('anthropic', 'claude-haiku-5-5', Date.parse('2026-11-22')) as LlmTariff;
  const original = tariff.pdfPageTokenBound;
  try {
    tariff.pdfPageTokenBound = undefined as unknown as number;
    const neverDb = { doc() { assert.fail('unbounded PDFs must be refused before a reservation'); } } as unknown as Firestore;
    const provider = fakeProvider({ a: 1 }, { id: 'anthropic', model: 'claude-haiku-5-5' });
    const budgeted = withLlmBudget(provider, { db: neverDb, pool: 'free', nowMs: Date.parse('2026-11-22') });
    await assert.rejects(budgeted.structured(req), (error: unknown) => error instanceof SanadBudgetDenied && error.reason === 'unbounded');
    assert.equal(provider.calls.length, 0);
  } finally { tariff.pdfPageTokenBound = original; }
  sanadLog.info('test', 'PDF customer-data boundary, validation and page budget bounds passed');
}
main().catch((error) => { sanadLog.error('test', 'document boundary failed', error); process.exitCode = 1; });
