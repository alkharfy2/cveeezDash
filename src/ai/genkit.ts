import {genkit, type Genkit} from 'genkit';
import {googleAI} from '@genkit-ai/google-genai';
import { getGeminiKey, getGeminiKeys } from '@/lib/gemini-keys';

// Random pick from the key pool, so different serverless instances use different
// Gemini accounts and the combined rate limit scales with the number of keys.
const geminiApiKey = getGeminiKey();

if (!geminiApiKey) {
  console.warn('Warning: GOOGLE_GENAI_API_KEY or GEMINI_API_KEY environment variable is not set. AI features will not work.');
}

function normModel(m: string): string {
  return m.startsWith('googleai/') ? m : `googleai/${m}`;
}

// Models the AI flows use, in priority order. The PRIMARY gives best quality; the
// FALLBACK (lite) is tried when the primary is overloaded (503 "high demand") or
// quota-exhausted — it has SEPARATE free-tier quota and far fewer 503s, so replies
// keep working instead of failing. Both overridable via env (GEMINI_MODEL /
// GEMINI_FALLBACK_MODEL) with NO code change.
export const PRIMARY_GEMINI_MODEL = normModel(process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash');
export const FALLBACK_GEMINI_MODEL = normModel(process.env.GEMINI_FALLBACK_MODEL?.trim() || 'gemini-2.5-flash-lite');
export const GEMINI_MODELS = PRIMARY_GEMINI_MODEL === FALLBACK_GEMINI_MODEL
  ? [PRIMARY_GEMINI_MODEL]
  : [PRIMARY_GEMINI_MODEL, FALLBACK_GEMINI_MODEL];

export const ai = genkit({
  plugins: [googleAI({ apiKey: geminiApiKey })],
  model: PRIMARY_GEMINI_MODEL,
});

// One Genkit instance per (key, model) — cached. Lets the rotation try every key on
// the primary model, then every key on the fallback model: true per-key FAILOVER
// (multiplying effective quota) PLUS a model fallback when the primary is overloaded.
const poolCache = new Map<string, Genkit>();
export function getGeminiAiPool(model: string = PRIMARY_GEMINI_MODEL): Genkit[] {
  const keys = getGeminiKeys();
  const list = keys.length === 0 ? [geminiApiKey] : keys;
  return list.map((key) => {
    const ck = `${key}::${model}`;
    let inst = poolCache.get(ck);
    if (!inst) {
      inst = genkit({
        plugins: [googleAI({ apiKey: key })],
        model,
      });
      poolCache.set(ck, inst);
    }
    return inst;
  });
}
