import type { SanadEnv, SanadLlmProvider, SanadTranscriber } from '../types';
import { withLlmBudget, withAudioBudget, type SanadBudgetOptions } from '../budgeted';
import { anthropicProvider } from './anthropic';
import { geminiPaidProvider } from './gemini';
import { groqWhisperTranscriber } from './groq-whisper';

export function getSanadLlmProviders(env: SanadEnv = process.env, budget: SanadBudgetOptions): SanadLlmProvider[] {
  const providers: SanadLlmProvider[] = [];
  const anthropic = env.SANAD_ANTHROPIC_API_KEY?.trim();
  const gemini = env.SANAD_GEMINI_API_KEY?.trim();
  if (anthropic) providers.push(anthropicProvider({ apiKey: anthropic }));
  if (gemini) providers.push(geminiPaidProvider({ apiKey: gemini, model: env.SANAD_GEMINI_MODEL?.trim() || 'gemini-flash-latest', paidConfirmed: env.SANAD_GEMINI_PAID?.trim() === 'true' }));
  return providers.map((provider) => withLlmBudget(provider, budget));
}

export function getSanadTranscribers(env: SanadEnv = process.env, budget: SanadBudgetOptions): SanadTranscriber[] {
  const key = env.SANAD_GROQ_API_KEY?.trim();
  return key ? [withAudioBudget(groqWhisperTranscriber({ apiKey: key }), budget)] : [];
}
