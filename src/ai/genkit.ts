import {genkit} from 'genkit';
import {googleAI} from '@genkit-ai/google-genai';
import { getGeminiKey } from '@/lib/gemini-keys';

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
