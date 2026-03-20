import {genkit} from 'genkit';
import {googleAI} from '@genkit-ai/google-genai';

const geminiApiKey = process.env.GOOGLE_GENAI_API_KEY || process.env.GEMINI_API_KEY;

if (!geminiApiKey) {
  console.warn('Warning: GOOGLE_GENAI_API_KEY or GEMINI_API_KEY environment variable is not set. AI features will not work.');
}

export const ai = genkit({
  plugins: [googleAI({ apiKey: geminiApiKey })],
  model: 'googleai/gemini-2.5-flash',
});
