import type { SanadEnv, SanadLlmProvider, SanadTranscriber } from '../types';
import { anthropicProvider } from './anthropic';
import { geminiPaidProvider } from './gemini';
import { groqWhisperTranscriber } from './groq-whisper';

export function getSanadLlmProviders(env: SanadEnv = process.env): SanadLlmProvider[] {
  const providers: SanadLlmProvider[] = [];
  const anthropic = env.SANAD_ANTHROPIC_API_KEY?.trim();
  const gemini = env.SANAD_GEMINI_API_KEY?.trim();
  if (anthropic) providers.push(anthropicProvider({ apiKey: anthropic }));
  if (gemini) providers.push(geminiPaidProvider({ apiKey: gemini, model: env.SANAD_GEMINI_MODEL?.trim() || 'gemini-flash-latest', paidConfirmed: env.SANAD_GEMINI_PAID?.trim() === 'true' }));
  return providers;
}

export function getSanadTranscribers(env: SanadEnv = process.env): SanadTranscriber[] {
  const key = env.SANAD_GROQ_API_KEY?.trim();
  return key ? [groqWhisperTranscriber({ apiKey: key })] : [];
}
