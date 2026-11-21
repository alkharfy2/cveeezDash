import type { SanadStructuredRequest, SanadUsage } from '../llm/types';
import { structuredJsonSchema } from '../llm/schema';

interface TariffVersion {
  id: string;
  provider: string;
  model: string | readonly string[];
  validFrom: string;
  validUntil: string;
  source: string;
  checkedOn: string;
}

export interface LlmTariff extends TariffVersion {
  kind: 'llm';
  inMicroUsdPerMTok: number;
  outMicroUsdPerMTok: number;
  imageTokenBound: number;
}

export interface AudioTariff extends TariffVersion {
  kind: 'audio';
  microUsdPerHour: number;
  minBilledSeconds: number;
}

export type SanadTariff = LlmTariff | AudioTariff;

export const TARIFFS: readonly SanadTariff[] = [
  {
    id: 'anthropic-haiku-2026-11-19', provider: 'anthropic', model: 'claude-haiku-5-5',
    validFrom: '2026-11-19', validUntil: '2027-07-01', checkedOn: '2026-11-19',
    source: 'anthropic.com pricing, DECISIONS.md 2026-11-19',
    kind: 'llm', inMicroUsdPerMTok: 100_000, outMicroUsdPerMTok: 500_000, imageTokenBound: 2_000,
  },
  {
    id: 'gemini-flash-2027-01-01', provider: 'gemini-paid', model: ['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.6-flash'],
    validFrom: '2026-11-19', validUntil: '2027-07-01', checkedOn: '2026-11-19',
    source: 'ai.google.dev/gemini-api/docs/pricing, DECISIONS.md 2026-11-19',
    // The moving alias uses the higher announced price to keep reservations conservative.
    kind: 'llm', inMicroUsdPerMTok: 1_500_000, outMicroUsdPerMTok: 7_500_000, imageTokenBound: 2_000,
  },
  {
    id: 'groq-whisper-2026-11-21', provider: 'groq-whisper', model: 'whisper-large-v3',
    validFrom: '2026-11-21', validUntil: '2027-07-01', checkedOn: '2026-11-21',
    source: 'console.groq.com/docs/speech-to-text, checked 2026-11-21',
    kind: 'audio', microUsdPerHour: 111_000, minBilledSeconds: 10,
  },
];

export function findTariff(provider: string, model: string, nowMs: number): SanadTariff | null {
  return TARIFFS.find((t) => t.provider === provider
    && (typeof t.model === 'string' ? t.model === model : t.model.includes(model))
    && nowMs >= Date.parse(t.validFrom) && nowMs <= Date.parse(t.validUntil)) ?? null;
}

function positiveCost(amount: number): number | null {
  const cost = Math.max(1, Math.ceil(amount));
  return Number.isSafeInteger(cost) && amount >= 0 ? cost : null;
}

export function llmReserveMicroUsd(req: SanadStructuredRequest<unknown>, tariff: LlmTariff): number | null {
  if (req.maxTokens === undefined || !Number.isSafeInteger(req.maxTokens) || req.maxTokens <= 0) return null;
  const inputBound = Buffer.byteLength(req.system, 'utf8') + Buffer.byteLength(req.user, 'utf8')
    + Buffer.byteLength(JSON.stringify(structuredJsonSchema(req)), 'utf8') + 200
    + (req.images?.length ?? 0) * tariff.imageTokenBound;
  return positiveCost((inputBound * tariff.inMicroUsdPerMTok + req.maxTokens * tariff.outMicroUsdPerMTok) / 1_000_000);
}

export function llmActualMicroUsd(usage: SanadUsage, tariff: LlmTariff): number | null {
  if (![usage.inputTokens, usage.outputTokens].every((n) => Number.isSafeInteger(n) && n >= 0)) return null;
  return positiveCost((usage.inputTokens * tariff.inMicroUsdPerMTok + usage.outputTokens * tariff.outMicroUsdPerMTok) / 1_000_000);
}

export function audioReserveMicroUsd(boundSeconds: number, tariff: AudioTariff): number | null {
  if (!Number.isFinite(boundSeconds) || boundSeconds <= 0) return null;
  return positiveCost(Math.max(boundSeconds, tariff.minBilledSeconds) * tariff.microUsdPerHour / 3_600);
}

export function audioActualMicroUsd(seconds: number, tariff: AudioTariff): number | null {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return positiveCost(Math.max(seconds, tariff.minBilledSeconds) * tariff.microUsdPerHour / 3_600);
}
