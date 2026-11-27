import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { paidModelProviders, fixtureModelProviders } from '../sanad/cv/model-provider';
import { SanadProviderHttpError } from '../sanad/llm/providers/http';
import { SanadBudgetDenied, type SanadLlmProvider, type SanadStructuredRequest } from '../sanad/llm/types';

const req: SanadStructuredRequest<unknown> = {
  label: 'cv-provider-test', system: 'test', user: 'test', schema: z.unknown(), dataClass: 'customer', maxTokens: 10,
};
const customerText = 'private customer CV text';

async function main() {
  for (const wrap of [paidModelProviders, fixtureModelProviders]) {
    const reject = (error: unknown, check: (error: unknown) => boolean) => {
      const provider: SanadLlmProvider = {
        id: 'fake', model: 'fake', trainsOnInputs: false, testOnly: true,
        async structured() { throw error; },
      };
      const [sanitized] = wrap({ db: {} as Firestore, providers: [provider] });
      return assert.rejects(sanitized.structured(req), check);
    };

    // HTTP 401/429/503 retain only their status and reconstructed class/message.
    for (const status of [401, 429, 503]) {
      const original = Object.assign(new SanadProviderHttpError(status), { body: customerText, cause: new Error(customerText) });
      original.message = customerText;
      await reject(original, error => {
        assert.ok(error instanceof SanadProviderHttpError);
        assert.notEqual(error, original);
        assert.equal(error.status, status);
        assert.equal(error.message, `Sanad provider HTTP ${status}`);
        assert.equal('body' in error, false);
        assert.equal('cause' in error, false);
        assert.ok(!error.stack?.includes(customerText));
        return true;
      });
    }

    // Budget denial keeps its class, with the existing sanitized reason.
    await reject(new SanadBudgetDenied(customerText), error => {
      assert.ok(error instanceof SanadBudgetDenied);
      assert.equal(error.reason, 'reservation_denied');
      assert.equal(error.message, 'Sanad budget denied: reservation_denied');
      return true;
    });

    // Fixed timeout/request-failure categories survive without attached private data.
    for (const message of ['Sanad provider timeout', 'Sanad provider request failed']) {
      const original = Object.assign(new Error(message), { body: customerText, cause: new Error(customerText) });
      await reject(original, error => {
        assert.ok(error instanceof Error);
        assert.notEqual(error, original);
        assert.equal(error.message, message);
        assert.equal('body' in error, false);
        assert.equal('cause' in error, false);
        return true;
      });
    }

    // Unknown errors, lookalikes and malformed statuses never preserve customer text.
    for (const original of [
      new Error(customerText), new Error(`Sanad provider timeout: ${customerText}`),
      Object.assign(new Error(customerText), { name: 'SanadProviderHttpError', status: 401 }),
      new SanadProviderHttpError(customerText as unknown as number),
      customerText, null,
    ]) {
      await reject(original, error => {
        assert.ok(error instanceof Error);
        assert.equal(error.constructor, Error);
        assert.equal(error.message, 'provider_error');
        assert.equal('status' in error, false);
        assert.ok(!error.stack?.includes(customerText));
        return true;
      });
    }
  }
  console.log('✓ CV provider safe HTTP status, budget denial, transport failures, and private error sanitization');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
