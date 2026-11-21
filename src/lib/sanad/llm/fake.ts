/**
 * Test double for Sanad's LLM boundary. `callStructured` refuses it when NODE_ENV is
 * "production", so it can never answer a real customer.
 */
import type { SanadLlmProvider, SanadProviderAnswer, SanadStructuredRequest } from './types';

export type FakeReply = unknown | ((req: SanadStructuredRequest<unknown>) => unknown);

export interface FakeProvider extends SanadLlmProvider {
  calls: SanadStructuredRequest<unknown>[];
}

/**
 * `reply` is returned as the model's JSON. Use the `THROW` / `NO_ANSWER` sentinels to
 * simulate an outage or an empty reply.
 */
export const THROW = Symbol('throw');
export const NO_ANSWER = Symbol('no-answer');

export function fakeProvider(
  reply: FakeReply,
  opts: { id?: string; model?: string; trainsOnInputs?: boolean; testOnly?: boolean } = {},
): FakeProvider {
  const calls: SanadStructuredRequest<unknown>[] = [];
  return {
    id: opts.id ?? 'fake',
    model: opts.model ?? 'fake-1',
    trainsOnInputs: opts.trainsOnInputs ?? false,
    testOnly: opts.testOnly ?? true,
    calls,
    async structured(req): Promise<SanadProviderAnswer | null> {
      calls.push(req);
      const out = typeof reply === 'function' ? (reply as (r: typeof req) => unknown)(req) : reply;
      if (out === THROW) throw new Error('fake outage');
      if (out === NO_ANSWER) return null;
      return {
        json: out,
        usage: { provider: this.id, model: this.model, inputTokens: req.system.length + req.user.length, outputTokens: 100 },
      };
    },
  };
}
