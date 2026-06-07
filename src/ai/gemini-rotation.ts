import { type Genkit } from 'genkit';
import { getGeminiAiPool } from '@/ai/genkit';

// Shared per-KEY circuit breaker across ALL Gemini operations (auto-reply, extract,
// summarize, classify). Indexed by the deterministic pool position, so once a key
// 429s in ANY flow every flow skips it for the cooldown window — no flow re-hammers
// an exhausted key.
const keyCooldownUntil: number[] = [];
const GEMINI_COOLDOWN_MS = 5 * 60_000;
let rrCounter = 0; // round-robin start so load spreads across keys

function errText(error: unknown): string {
  return error instanceof Error
    ? `${error.name} ${error.message} ${error.stack || ''}`
    : String(error);
}

export function isGeminiQuotaError(error: unknown): boolean {
  return /RESOURCE_EXHAUSTED|429|Too Many Requests|quota|rate-limit|rate limit/i.test(errText(error));
}

/**
 * A key-level error means "this specific key can't serve the request right now, try
 * the next key" — covers both quota/rate-limit AND an invalid/expired/forbidden key
 * (e.g. a freshly-added key that's wrong). We skip to the next key on these instead of
 * failing the whole request, so one bad key never degrades replies.
 */
function isGeminiKeyError(error: unknown): boolean {
  if (isGeminiQuotaError(error)) return true;
  return /API_KEY_INVALID|API key not valid|API key expired|expired|PERMISSION_DENIED|permission denied|\b401\b|\b403\b|invalid authentication|unregistered|API key not found/i.test(
    errText(error),
  );
}

/**
 * Build one flow per configured Gemini key (via `define`) and return a runner that
 * rotates across all keys with per-key failover + cooldown:
 *  - quota/rate-limit on a key → cool it down 5 min and advance to the NEXT key
 *    (same Gemini quality), so the multi-key pool actually multiplies effective quota;
 *  - a non-quota (transient/parse) error → throw immediately so the caller's own
 *    try/catch handles it (and doesn't burn the remaining keys on a one-off blip);
 *  - all keys exhausted/cooling → throw the last quota error.
 * The flows are built once, at module load.
 */
export function makeRotatingGeminiOp<I, O>(
  define: (ai: Genkit, idx: number) => (input: I) => Promise<O>,
  label: string,
): (input: I) => Promise<O> {
  const flows = getGeminiAiPool().map((ai, i) => define(ai, i));

  return async (input: I): Promise<O> => {
    const n = flows.length;
    if (n === 0) throw new Error(`${label}: no Gemini keys configured`);

    const now = Date.now();
    const start = rrCounter++ % n;
    let lastError: unknown = new Error(`${label}: all Gemini keys exhausted`);

    for (let i = 0; i < n; i++) {
      const idx = (start + i) % n;
      if ((keyCooldownUntil[idx] || 0) > now) continue; // skip a cooling-down key

      try {
        return await flows[idx](input);
      } catch (error) {
        lastError = error;
        if (isGeminiKeyError(error)) {
          keyCooldownUntil[idx] = Date.now() + GEMINI_COOLDOWN_MS;
          const why = isGeminiQuotaError(error) ? 'quota/rate limit' : 'invalid/forbidden key';
          console.warn(`[ai:gemini] ${label} key #${idx} ${why} — trying next key`);
          continue; // advance to the next Gemini key
        }
        throw error; // genuine non-key error (transient/parse) → let the caller decide
      }
    }

    throw lastError; // every key exhausted / cooling down
  };
}
