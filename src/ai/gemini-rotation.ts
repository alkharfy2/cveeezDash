import { type Genkit } from 'genkit';
import { getGeminiAiPool } from '@/ai/genkit';

// Shared per-KEY circuit breaker across ALL Gemini operations (auto-reply, extract,
// summarize, classify). Indexed by the deterministic pool position, so once a key
// 429s in ANY flow every flow skips it for the cooldown window — no flow re-hammers
// an exhausted key.
const keyCooldownUntil: number[] = [];
const GEMINI_COOLDOWN_MS = 5 * 60_000;
let rrCounter = 0; // round-robin start so load spreads across keys

export function isGeminiQuotaError(error: unknown): boolean {
  const text = error instanceof Error
    ? `${error.name} ${error.message} ${error.stack || ''}`
    : String(error);
  return /RESOURCE_EXHAUSTED|429|Too Many Requests|quota|rate-limit|rate limit/i.test(text);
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
        if (isGeminiQuotaError(error)) {
          keyCooldownUntil[idx] = Date.now() + GEMINI_COOLDOWN_MS;
          console.warn(`[ai:gemini] ${label} key #${idx} quota/rate limit — trying next key`);
          continue; // advance to the next Gemini key
        }
        throw error; // non-quota → let the caller decide
      }
    }

    throw lastError; // every key exhausted / cooling down
  };
}
