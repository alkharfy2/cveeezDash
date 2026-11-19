/**
 * Sanad's LLM boundary. Every Sanad prompt goes through `callStructured`, never a provider
 * SDK directly, so two rules hold in one place:
 *
 *  1. Customer data (CVs, profiles, voice, matching, tailoring) only reaches PAID providers —
 *     a free tier may train on what it is sent (Google's pricing page says so for Gemini's).
 *     docs/sanad/DECISIONS.md, rule under round 2.
 *  2. A provider's answer is re-validated against the caller's zod schema here, whatever the
 *     provider claims, and anything invalid counts as no answer.
 *
 * Provider order (owner decision #8): Claude Haiku 5.5 first, paid Gemini second — wired once
 * the keys are funded. Until then tests use a `fake` provider, which production refuses.
 */
import type { z } from 'zod';

/** `public` = job posts and other published text. `customer` = anything about a customer. */
export type SanadDataClass = 'public' | 'customer';

export interface SanadStructuredRequest<T> {
  /** For logs and cost attribution. */
  label: string;
  system: string;
  user: string;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  dataClass: SanadDataClass;
  maxTokens?: number;
}

export interface SanadUsage {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface SanadProviderAnswer {
  /** Raw parsed JSON from the model — validated by `callStructured`, not trusted. */
  json: unknown;
  usage?: SanadUsage;
}

export interface SanadLlmProvider {
  id: string;
  /** `paid` = content not used for training · `free` = may be · `fake` = tests only. */
  tier: 'paid' | 'free' | 'fake';
  /** Returns null (or throws) when it has no answer; never invents a fallback value. */
  structured(req: SanadStructuredRequest<unknown>): Promise<SanadProviderAnswer | null>;
}

export type SanadLlmError = 'no_provider' | 'unavailable' | 'invalid_output';

export interface SanadStructuredResult<T> {
  value: T | null;
  usage: SanadUsage[];
  error?: SanadLlmError;
  /** Providers tried, in order, with what happened — for logs, never shown to customers. */
  attempts: { provider: string; outcome: 'ok' | 'null' | 'threw' | 'invalid' | 'skipped' }[];
}

type Env = Record<string, string | undefined>;

/** Why a provider may not take this request, or null if it may. */
export function providerRefusal(
  p: Pick<SanadLlmProvider, 'tier'>,
  dataClass: SanadDataClass,
  env: Env = process.env,
): string | null {
  if (p.tier === 'fake' && env.NODE_ENV === 'production') return 'fake provider in production';
  if (p.tier === 'free' && dataClass === 'customer') return 'customer data on a free tier';
  return null;
}

/** Walk the providers in order; first schema-valid answer wins. Never throws. */
export async function callStructured<T>(
  providers: readonly SanadLlmProvider[],
  req: SanadStructuredRequest<T>,
  env: Env = process.env,
): Promise<SanadStructuredResult<T>> {
  const usage: SanadUsage[] = [];
  const attempts: SanadStructuredResult<T>['attempts'] = [];
  let sawInvalid = false;
  let eligible = 0;

  for (const p of providers) {
    if (providerRefusal(p, req.dataClass, env)) {
      attempts.push({ provider: p.id, outcome: 'skipped' });
      continue;
    }
    eligible++;
    let answer: SanadProviderAnswer | null = null;
    try {
      answer = await p.structured(req as SanadStructuredRequest<unknown>);
    } catch (err) {
      // Message only: provider errors can embed keys or request ids.
      console.warn(`[sanad-llm:${req.label}] ${p.id} threw — ${err instanceof Error ? err.message.slice(0, 160) : 'error'}`);
      attempts.push({ provider: p.id, outcome: 'threw' });
      continue;
    }
    if (answer?.usage) usage.push(answer.usage);
    if (!answer) {
      attempts.push({ provider: p.id, outcome: 'null' });
      continue;
    }
    const parsed = req.schema.safeParse(answer.json);
    if (!parsed.success) {
      sawInvalid = true;
      attempts.push({ provider: p.id, outcome: 'invalid' });
      continue;
    }
    attempts.push({ provider: p.id, outcome: 'ok' });
    return { value: parsed.data, usage, attempts };
  }

  const error: SanadLlmError = eligible === 0 ? 'no_provider' : sawInvalid ? 'invalid_output' : 'unavailable';
  return { value: null, usage, attempts, error };
}
