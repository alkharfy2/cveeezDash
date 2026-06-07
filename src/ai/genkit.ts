import {genkit, type Genkit} from 'genkit';
import {googleAI} from '@genkit-ai/google-genai';
import { getGeminiKey, getGeminiKeys } from '@/lib/gemini-keys';

// Random pick from the key pool, so different serverless instances use different
// Gemini accounts and the combined rate limit scales with the number of keys.
const geminiApiKey = getGeminiKey();

if (!geminiApiKey) {
  console.warn('Warning: GOOGLE_GENAI_API_KEY or GEMINI_API_KEY environment variable is not set. AI features will not work.');
}

export const ai = genkit({
  plugins: [googleAI({ apiKey: geminiApiKey })],
  model: 'googleai/gemini-2.5-flash',
});

// One Genkit instance per configured Gemini key. The high-volume auto-reply path
// rotates through these for true per-key FAILOVER: when one key is exhausted /
// rate-limited it advances to the NEXT key (same Gemini quality) before dropping to
// other providers — so the multi-key pool actually multiplies effective quota
// instead of one random key per instance carrying all traffic.
const poolCache = new Map<string, Genkit>();
export function getGeminiAiPool(): Genkit[] {
  const keys = getGeminiKeys();
  if (keys.length === 0) return [ai];
  return keys.map((key) => {
    let inst = poolCache.get(key);
    if (!inst) {
      inst = genkit({
        plugins: [googleAI({ apiKey: key })],
        model: 'googleai/gemini-2.5-flash',
      });
      poolCache.set(key, inst);
    }
    return inst;
  });
}
