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
   * `totalMs` and `totalBudgetMs` are HONOURED: they bound the whole key/model
   * rotation — see runStructuredPrompt. The rest are still accepted and
   * ignored; they tune the site gateway's per-attempt behaviour, which this
   * adapter does not implement. Typed loosely so a flow can pass whatever
   * upstream passes without an edit.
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

  /**
   * A REAL ceiling on the rotation. These knobs used to be documented as
   * "accepted and IGNORED".
   *
   * The rotation walks every model x every key with no clock. Locally that is
   * invisible — one healthy key answers in 9 s. In production, where several
   * keys fail slowly, /api/cv/write burned its ENTIRE 300 s function and
   * returned 504, while the same two operations measured 71 s against a working
   * key. Nothing was broken; the ladder simply had permission to run forever.
   *
   * Callers were already passing budgets and reasoning about them (harvest sizes
   * one from its own remaining deadline). Honouring them costs one wrapper and
   * turns those numbers from decoration into the contract they read as.
   */
  /**
   * A DEFAULT ceiling, not just an honoured override.
   *
   * No CV flow passes a budget today, so honouring the option alone would have
   * changed nothing — the rotation would still be free to run until the
   * platform killed the function, which is exactly the 504 this is fixing.
   *
   * 90 s is sized from measurement, not taste: structuring the real task text
   * took 29 s and writing it 42 s against a healthy key. 90 s leaves ample room
   * for a slow-but-working key while still letting TWO of these plus their
   * fallbacks finish inside /api/cv/write's 300 s ceiling.
   */
  const budgetMs = opts.totalBudgetMs ?? opts.totalMs ?? 90_000;
  const runBounded = (): Promise<O> => {
    if (!budgetMs || budgetMs <= 0) return run(input);
    // A function, not a pre-started promise: the fallback decides WHEN the
    // primary runs, and racing an already-running call would start the clock
    // before it was asked to.
    let timer: ReturnType<typeof setTimeout>;
    return Promise.race([
      run(input),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label}: rotation exceeded ${budgetMs}ms`)),
          budgetMs,
        );
      }),
      // Losing the race does not cancel the rotation — Genkit has no abort here
      // — but it does free the caller to fall back, which is the point. Clear
      // the timer so a fast success does not hold the event loop open.
    ]).finally(() => clearTimeout(timer));
  };

  const result = await runStructuredWithFallback<O>({
    label,
    primary: runBounded,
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
