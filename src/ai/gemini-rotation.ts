import { type Genkit } from 'genkit';
import { getGeminiAiPool, GEMINI_MODELS } from '@/ai/genkit';

// Shared circuit breakers across ALL Gemini operations (auto-reply, extract,
// summarize, classify, copilot). Per-KEY cooldown (quota/bad key) is indexed by
// `model#idx`; per-MODEL cooldown handles 503 overload (which is model-global, not
// key-specific) so we don't re-probe an overloaded model on every request.
const keyCooldownUntil = new Map<string, number>();
const modelCooldownUntil = new Map<string, number>();
const KEY_COOLDOWN_MS = 5 * 60_000;
const MODEL_OVERLOAD_COOLDOWN_MS = 90_000;
let rrCounter = 0; // round-robin start so load spreads across keys

function errText(error: unknown): string {
  return error instanceof Error
    ? `${error.name} ${error.message} ${error.stack || ''}`
    : String(error);
}

export function isGeminiQuotaError(error: unknown): boolean {
  return /RESOURCE_EXHAUSTED|429|Too Many Requests|quota|rate-limit|rate limit/i.test(errText(error));
}

// 503 / model overloaded — temporary capacity issue, model-GLOBAL (every key sees it),
// so the fix is to switch MODEL, not key.
function isGeminiOverloaded(error: unknown): boolean {
  return /\b503\b|UNAVAILABLE|overloaded|high demand|temporarily/i.test(errText(error));
}

// Invalid / expired / forbidden key — skip THIS key, try the next one.
function isInvalidKeyError(error: unknown): boolean {
  return /API_KEY_INVALID|API key not valid|API key expired|expired|PERMISSION_DENIED|permission denied|\b401\b|\b403\b|invalid authentication|unregistered|API key not found/i.test(
    errText(error),
  );
}

/**
 * Build one flow per (model, key) via `define` and return a runner that:
 *  - tries the PRIMARY model across all keys (rotating start, per-key cooldown on
 *    quota / bad key so each key's separate quota is used);
 *  - on a 503 overload (model-global) cools that model down briefly and switches to
 *    the FALLBACK model (which has separate quota + far fewer 503s);
 *  - on a genuine non-recoverable error (schema/network) throws to the caller.
 * Net: the reply only fails after EVERY key on EVERY model is exhausted — so adding
 * keys or the lite fallback keeps replies working.
 */
export function makeRotatingGeminiOp<I, O>(
  /**
   * `model` is passed as a third argument for callers whose operation is NOT a
   * flow built on the given Genkit instance. `@/ai/gateway` is the case: its
   * prompts are already bound to the module-level `ai`, so the instance handed
   * in here is unusable and the only way it can honour the rotation is to pass
   * the model (and the matching key) per CALL. Existing callers that build a
   * flow on `ai` simply ignore the extra argument.
   */
  define: (ai: Genkit, idx: number, model: string) => (input: I) => Promise<O>,
  label: string,
  /**
   * Model ladder for THIS operation, strongest first. Defaults to the app-wide
   * GEMINI_MODELS.
   *
   * Per-operation models exist because one global default cannot be right for
   * every job. Most flows here are classification or short replies, where Flash
   * is both sufficient and cheap. Writing a client's CV is not that: it is the
   * product the client pays for, and the difference between a Flash summary and
   * a Pro one is the difference between a CV that reads written and one that
   * reads generated. Spending a Pro call there costs a fraction of one percent
   * of the sale, while spending Pro on every classification call would be
   * waste.
   */
  models: readonly string[] = GEMINI_MODELS,
): (input: I) => Promise<O> {
  const perModel = models.map((model) => ({
    model,
    flows: getGeminiAiPool(model).map((aiInstance, i) => define(aiInstance, i, model)),
  }));

  return async (input: I): Promise<O> => {
    let lastError: unknown = new Error(`${label}: all Gemini models/keys exhausted`);

    for (const { model, flows } of perModel) {
      const n = flows.length;
      if (n === 0) continue;
      if ((modelCooldownUntil.get(model) || 0) > Date.now()) continue; // model overloaded recently

      const start = rrCounter++ % n;
      for (let i = 0; i < n; i++) {
        const idx = (start + i) % n;
        const ck = `${model}#${idx}`;
        if ((keyCooldownUntil.get(ck) || 0) > Date.now()) continue; // key cooling down

        try {
          return await flows[idx](input);
        } catch (error) {
          lastError = error;

          if (isGeminiOverloaded(error)) {
            modelCooldownUntil.set(model, Date.now() + MODEL_OVERLOAD_COOLDOWN_MS);
            console.warn(`[ai:gemini] ${label} model ${model} overloaded (503) — switching to fallback model`);
            break; // model-global: stop trying keys, move to the next model
          }

          if (isGeminiQuotaError(error) || isInvalidKeyError(error)) {
            keyCooldownUntil.set(ck, Date.now() + KEY_COOLDOWN_MS);
            const why = isGeminiQuotaError(error) ? 'quota/rate limit' : 'invalid/forbidden key';
            console.warn(`[ai:gemini] ${label} ${model} key #${idx} ${why} — trying next key`);
            continue; // advance to the next key (separate quota)
          }

          /**
           * A caller can mark its own failure as worth another attempt.
           *
           * `@/ai/gateway` validates the model's output INSIDE the operation so
           * a malformed object counts as a failed attempt rather than a
           * successful call with unusable data — but that only works if the
           * rotation actually advances. It used to rethrow here, so the very
           * first schema miss ended the ladder on its first model and the
           * remaining models never ran. No cooldown is set: the KEY is fine,
           * only this attempt's output was.
           */
          if ((error as { retryable?: boolean })?.retryable === true) {
            // The reason is in the message (empty output / which schema paths
            // failed / attempt timeout). Without it these lines were
            // indistinguishable and said nothing about what to fix.
            const why = error instanceof Error ? error.message.slice(0, 160) : String(error).slice(0, 160);
            console.warn(`[ai:gemini] ${label} ${model} key #${idx} unusable — ${why} — trying next`);
            continue;
          }

          throw error; // genuine non-recoverable error → let the caller decide
        }
      }
      // this model exhausted → fall through to the next model
    }

    throw lastError; // every key on every model is exhausted/cooling
  };
}
