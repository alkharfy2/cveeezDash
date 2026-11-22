import type { SanadEnv, SanadLlmProvider, SanadTranscriber } from '../types';
import { withLlmBudget, withAudioBudget, type SanadBudgetOptions } from '../budgeted';
import { anthropicProvider } from './anthropic';
import { geminiPaidProvider } from './gemini';
import { groqWhisperTranscriber } from './groq-whisper';

/**
 * Gemini models tried in order. The moving alias comes first; a pinned model backs it up, because the alias
 * answered 503 «UNAVAILABLE» for every request on 2026-11-22 while gemini-3.6-flash answered in ~1 s. A
 * retired pinned model answers 404, which is an unbilled refusal, so the ladder never dies with it.
 * SANAD_GEMINI_MODEL overrides the ladder (comma-separated). Every model needs a tariff row.
 */
export const DEFAULT_GEMINI_MODELS = ['gemini-flash-latest', 'gemini-3.6-flash'] as const;

export function getSanadLlmProviders(env: SanadEnv = process.env, budget: SanadBudgetOptions): SanadLlmProvider[] {
  const providers: SanadLlmProvider[] = [];
  const anthropic = env.SANAD_ANTHROPIC_API_KEY?.trim();
  const gemini = env.SANAD_GEMINI_API_KEY?.trim();
  if (anthropic) providers.push(anthropicProvider({ apiKey: anthropic }));
  if (gemini) {
    const configured = (env.SANAD_GEMINI_MODEL ?? '').split(',').map((m) => m.trim()).filter(Boolean);
    const models = [...new Set(configured.length ? configured : DEFAULT_GEMINI_MODELS)];
    for (const model of models) {
      providers.push(geminiPaidProvider({ apiKey: gemini, model, paidConfirmed: env.SANAD_GEMINI_PAID?.trim() === 'true' }));
    }
  }
  return providers.map((provider) => withLlmBudget(provider, budget));
}

export function getSanadTranscribers(env: SanadEnv = process.env, budget: SanadBudgetOptions): SanadTranscriber[] {
  const key = env.SANAD_GROQ_API_KEY?.trim();
  return key ? [withAudioBudget(groqWhisperTranscriber({ apiKey: key }), budget)] : [];
}
