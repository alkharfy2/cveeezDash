/**
 * Gemini API key pool.
 *
 * Different Google accounts have INDEPENDENT rate limits, so spreading requests
 * across multiple keys multiplies effective throughput and survives one account
 * hitting its quota. Configure as GEMINI_API_KEY, GEMINI_API_KEY_2, GEMINI_API_KEY_3…
 *
 * `.trim()` guards against a trailing newline (e.g. when a key is added via
 * `vercel env add` over stdin).
 */
export function getGeminiKeys(): string[] {
  const raw = [
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_API_KEY_2,
    process.env.GEMINI_API_KEY_3,
    process.env.GOOGLE_GENAI_API_KEY,
    process.env.GOOGLE_API_KEY,
  ];
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const k of raw) {
    const key = k?.trim();
    if (key && !seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }
  return keys;
}

/**
 * Pick a Gemini key at random from the pool (spreads load across accounts).
 * Returns '' if none configured. Random (not round-robin) so it also spreads
 * load when called once per serverless instance, e.g. at genkit init.
 */
export function getGeminiKey(): string {
  const keys = getGeminiKeys();
  if (keys.length === 0) return '';
  if (keys.length === 1) return keys[0];
  return keys[Math.floor(Math.random() * keys.length)];
}
