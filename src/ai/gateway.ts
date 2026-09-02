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
 *     accepting them keeps the flow files unedited. `models` and
 *     `primaryBudgetMs` are the exceptions — those two ARE honoured, because
 *     the model ladder and the time the rotation is allowed to spend are the
 *     two things that decide whether a call reaches an answer at all.
 */

import type { Genkit } from 'genkit';
import type { z, ZodType } from 'zod';
import { makeRotatingGeminiOp } from '@/ai/gemini-rotation';
import { getGeminiKeys } from '@/lib/gemini-keys';
import { CV_STRUCTURE_MODELS } from '@/lib/cv-v2/ai/models';
import { runStructuredWithFallback } from '@/lib/cv-v2/ai/structured-fallback';

/**
 * A Genkit prompt, as `ai.definePrompt(...)` returns it.
 *
 * Typed loosely on purpose: the flows build these with their own input/output
 * schemas and this adapter only ever calls them.
 */
export type StructuredPrompt<I> = (
  input: I,
  opts?: { abortSignal?: AbortSignal; model?: string; config?: Record<string, unknown> },
) => Promise<{ output?: unknown } | undefined>;

export interface LadderBudget {
  /**
   * Accepted and ignored — these tune the site gateway's per-attempt ladder,
   * which this adapter does not implement.
   *
   * The ceiling that DOES apply lives in runStructuredWithFallback, because
   * that is the one function every caller shares: cv-structure-from-text and
   * cv-write-content call it directly and never come through here at all. Set
   * it with `primaryBudgetMs` on RunPromptOptions rather than with any of the
   * names below.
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
  /**
   * Model ladder for this call, strongest first. Defaults to
   * CV_STRUCTURE_MODELS — the ladder these flows were tuned against, and one
   * that ends in a moving alias so it cannot go fully dead when a pinned
   * version is retired. NOT the app-wide GEMINI_MODELS: that pair is the
   * WhatsApp auto-reply's ladder and carries only two entries, which left the
   * CV flows with a single real model to fall down to.
   */
  models?: readonly string[];
  /**
   * Ceiling on the Gemini rotation before the cross-provider fallback takes
   * over. MUST be smaller than the calling route's own deadline, or the route
   * times out first and the fallback never runs at all — see the note at the
   * call to runStructuredWithFallback.
   */
  primaryBudgetMs?: number;
}

/**
 * Ceiling on a single (key, model) attempt inside the rotation.
 *
 * 20 s, measured: a bare PONG on gemini-3.5-flash returns in 7-10 s, and a real
 * structured CV prompt is slower again. A 12 s cap looked generous against the
 * PONG figure and in practice cut every healthy attempt short — the rotation
 * log filled with "attempt timed out" for keys that were simply working.
 */
const ATTEMPT_TIMEOUT_MS = Number(process.env.CV_AI_ATTEMPT_TIMEOUT_MS) || 20_000;

/**
 * Default ceiling on the whole Gemini rotation.
 *
 * Sized from the live pool rather than a guess: six keys × a three-model
 * ladder, where a failing key answers in milliseconds (401 / 429) and a healthy
 * one answers in 7-10 s. 35 s covers the dead-key sweep plus two real attempts,
 * and leaves a 90 s route deadline enough room for both cross-provider fallback
 * attempts (25 s each) underneath it.
 */
const DEFAULT_PRIMARY_BUDGET_MS = Number(process.env.CV_AI_PRIMARY_BUDGET_MS) || 35_000;

/**
 * Run one attempt and turn its abort into a RETRYABLE failure.
 *
 * The rotation only advances on the error shapes it recognises (quota,
 * overload, bad key) or on the `retryable` marker; anything else it rethrows to
 * the caller. An attempt timeout is the one case where continuing is obviously
 * right — this key/model is slow, the next one may not be — so it has to be
 * tagged, or adding the timeout above would have made the ladder STOP at the
 * first slow key instead of stepping over it.
 */
async function callWithAttemptTimeout<I>(
  prompt: StructuredPrompt<I>,
  input: I,
  opts: { model: string; abortSignal: AbortSignal; config: Record<string, unknown> },
): Promise<{ output?: unknown } | undefined> {
  try {
    return await prompt(input, opts);
  } catch (e) {
    const msg = e instanceof Error ? `${e.name} ${e.message}` : String(e);
    if (opts.abortSignal.aborted || /abort|timed?[ -]?out|TimeoutError/i.test(msg)) {
      throw Object.assign(new Error(`attempt timed out after ${ATTEMPT_TIMEOUT_MS}ms`), {
        retryable: true,
      });
    }
    throw e;
  }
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
   * ROTATE FOR REAL.
   *
   * The prompt is already bound to the module-level Genkit instance by the flow
   * that built it, so the per-(key, model) instance the rotation hands us is
   * unusable — and this factory used to simply ignore it. That made the
   * rotation decorative: every "attempt" re-ran the SAME key on the SAME model,
   * so a quota-dead primary model failed N times identically instead of walking
   * down to a model that still answers. Measured on this project's own key:
   * gemini-3.6-flash returned 429 (free-tier daily cap) while gemini-3.5-flash
   * answered in 7 s — a difference the ladder existed to find and could not.
   *
   * Genkit lets both be overridden per call: `model` on the prompt options, and
   * `config.apiKey`, which the googleai plugin documents as "Overrides the
   * plugin-configured API key, if specified". Verified against the live API —
   * a deliberately invalid apiKey here fails with 400 "API key not valid",
   * proving the override reaches the request.
   */
  const run = makeRotatingGeminiOp<I, O>(
    (_ai: Genkit, idx: number, model: string) => async (i: I) => {
      const keys = getGeminiKeys();
      // Mirrors getGeminiAiPool's own indexing: it maps over the same key list,
      // so `idx` addresses the same key the rotation thinks it is trying. With
      // no pool configured there is nothing to override and the plugin's own
      // key stands.
      const apiKey = keys[idx];
      const res = await callWithAttemptTimeout(prompt, i, {
        model,
        /**
         * Cap ONE attempt, so a single slow key cannot spend the whole ladder's
         * budget. Measured against the live pool: three of the six production
         * keys answer 401 in milliseconds and one is simply slow — without this
         * the slow one was still in flight when the budget expired, and the
         * ladder never reached the next MODEL, which is where the answer was
         * (free-tier request quota is counted per model, so the same key that
         * is 429 on one model often answers on another).
         *
         * Genkit forwards abortSignal to the provider's fetch, so this cancels
         * the request rather than just abandoning it.
         */
        abortSignal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
        config: {
          ...(apiKey ? { apiKey } : {}),
          ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
        },
      });
      const out = res?.output;
      if (out == null) {
        throw Object.assign(new Error('Empty AI output'), { retryable: true });
      }
      // Validate INSIDE the rotation, so a model that returns a malformed object
      // is treated as a failed attempt and the next key/model gets a turn —
      // rather than surfacing as a successful call with unusable data. The
      // `retryable` marker is what makes the rotation advance instead of
      // rethrowing on the first miss.
      const parsed = schema.safeParse(out);
      if (!parsed.success) {
        throw Object.assign(
          new Error(`${label}: output failed schema — ${parsed.error.issues.slice(0, 3).map((x) => x.path.join('.') || '(root)').join(', ')}`),
          { retryable: true },
        );
      }
      return parsed.data as O;
    },
    label,
    // The caller's ladder when it named one, otherwise the CV ladder — never
    // the two-entry app-wide default, which is the WhatsApp reply's.
    opts.models ?? CV_STRUCTURE_MODELS,
  );

  const result = await runStructuredWithFallback<O>({
    label,
    primary: () => run(input),
    /**
     * The primary budget MUST fit inside the caller's own deadline.
     *
     * /api/cv-v2/ai and /api/cv-v2/enrich-stream both abandon a flow at 45 s
     * (FLOW_DEADLINE_MS) while runStructuredWithFallback's default ceiling on
     * the Gemini rotation is 60 s. When Gemini is slow rather than instantly
     * failing, the route's deadline always fired FIRST — so the Groq/Zen/NVIDIA
     * replay that exists precisely for a dead Gemini could never start, and the
     * user got a 504 from a path that had a working provider left untried.
     * Callers pass their own number; see DEFAULT_PRIMARY_BUDGET_MS for how the
     * default is sized.
     *
     * `totalBudgetMs` is accepted as the same thing under its upstream name.
     * The two import flows (cv-from-document, cv-from-pdf-text) have always
     * passed it, and it has always been discarded — so the multimodal import
     * ran with NO ceiling of its own and could spend the default 60 s primary
     * plus two 25 s fallback attempts, 110 s, inside a 60 s function. The
     * platform killed it mid-flight, the connection dropped with no response,
     * and the browser reported the bare TypeError the import panel translates
     * as «ما قدرناش نوصل للخادم». Honouring the number the caller already
     * computed is the fix.
     */
    primaryBudgetMs:
      opts.primaryBudgetMs
      ?? (typeof opts.totalBudgetMs === 'number' && opts.totalBudgetMs > 0
        ? opts.totalBudgetMs
        : undefined)
      ?? DEFAULT_PRIMARY_BUDGET_MS,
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
