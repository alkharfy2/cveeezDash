/**
 * `runStructuredPrompt` — DASHBOARD ADAPTER.
 *
 * The eleven ported `cv-v2-*` AI flows all call this one function. Upstream it
 * is the front door of a 592-line gateway that drags in a whole `providers/`
 * subsystem (config, cooldown ledger, OpenAI-compat client) plus
 * `zod-to-json-schema` — roughly 1,500 lines of transport this app already has
 * its own version of.
 *
 * So the transport is swapped once, here, instead of eleven times in the flows.
 * Every flow file ports BYTE-IDENTICAL, which matters more than it sounds: those
 * files are the prompts, they are the actual asset, and a diff in one of them is
 * a silent quality regression nobody would notice until a client complained.
 *
 * Behaviour differences from upstream, deliberately:
 *   - Key/model rotation is the dashboard's `makeRotatingGeminiOp`, not the
 *     site's cooldown ledger. Same intent, already proven here.
 *   - The OpenAI-compat fallback is the dashboard's Groq path via
 *     `runStructuredWithFallback`, which matters because the Gemini free tier
 *     here is one key at 20 requests/day and it WILL run dry mid-order.
 *   - `LadderBudget` knobs (per-attempt timeouts, provider ladders) are accepted
 *     and ignored. They are tuning for a ladder this app does not have; silently
 *     accepting them keeps the flow files unedited.
 */

import type { Genkit } from 'genkit';
import type { z, ZodType } from 'zod';
import { makeRotatingGeminiOp } from '@/ai/gemini-rotation';
import { runStructuredWithFallback } from '@/lib/cv-v2/ai/structured-fallback';

/**
 * A Genkit prompt, as `ai.definePrompt(...)` returns it.
 *
 * Typed loosely on purpose: the flows build these with their own input/output
 * schemas and this adapter only ever calls them.
 */
export type StructuredPrompt<I> = (
  input: I,
  opts?: { abortSignal?: AbortSignal; config?: Record<string, unknown> },
) => Promise<{ output?: unknown } | undefined>;

export interface LadderBudget {
  /**
   * Accepted and ignored — these tune the site gateway's per-attempt ladder,
   * which this adapter does not implement.
   *
   * The ceiling that DOES apply lives in runStructuredWithFallback
   * (PRIMARY_BUDGET_MS), because that is the one function every caller shares:
   * cv-structure-from-text and cv-write-content call it directly and never come
   * through here at all. Bounding the rotation in this file changed nothing,
   * and the 504 survived it.
   */
  perAttemptMs?: number;
  attemptTimeoutMs?: number;
  totalMs?: number;
  totalBudgetMs?: number;
  maxAttempts?: number;
  maxFatalPerProvider?: number;
  providers?: readonly string[];
  [k: string]: unknown;
}

export interface RunPromptOptions extends LadderBudget {
  temperature?: number;
  maxTokens?: number;
  operation?: string;
}

/**
 * Run a structured prompt with key rotation and a cross-provider fallback.
 *
 * Signature matches upstream exactly so the flows need no edit.
 */
export async function runStructuredPrompt<I, S extends ZodType>(
  prompt: StructuredPrompt<I>,
  input: I,
  schema: S,
  opts: RunPromptOptions = {},
): Promise<z.infer<S>> {
  type O = z.infer<S>;
  const label = opts.operation ?? 'cv-v2-prompt';

  /**
   * The prompt is already bound to a Genkit instance by the flow that built it,
   * so the rotation's per-instance factory is handed a passthrough. Rotation
   * still does its job — it retries across keys and models, and Genkit picks up
   * the key from the config we pass through.
   */
  const run = makeRotatingGeminiOp<I, O>(
    (_ai: Genkit, _idx: number) => async (i: I) => {
      const res = await prompt(i, {
        config: opts.temperature !== undefined ? { temperature: opts.temperature } : undefined,
      });
      const out = res?.output;
      if (out == null) throw new Error('Empty AI output');
      // Validate INSIDE the rotation, so a model that returns a malformed object
      // is treated as a failed attempt and the next key gets a turn — rather
      // than surfacing as a successful call with unusable data.
      return schema.parse(out) as O;
    },
    label,
  );

  const result = await runStructuredWithFallback<O>({
    label,
    // Bounded inside runStructuredWithFallback, which every caller shares.
    primary: () => run(input),
    // The text replay needs the prompt as prose. Genkit prompt objects do not
    // expose their rendered template, so the fallback carries the input as JSON
    // and relies on the schema to shape the answer. Weaker than upstream's
    // rendered-prompt replay, and honest about it: when Gemini is dry this is
    // the difference between a degraded result and no result.
    system: `You are a CV writing assistant. Answer with a single JSON object matching the requested schema. Never invent facts, numbers, companies, or dates that are not in the input.`,
    user: `Operation: ${label}\n\nInput:\n${JSON.stringify(input, null, 2)}`,
    schema: schema as unknown as z.ZodType<O, z.ZodTypeDef, unknown>,
    maxTokens: opts.maxTokens ?? 5_000,
  });

  if (result == null) {
    throw new Error(`${label}: every provider failed`);
  }
  return result;
}
