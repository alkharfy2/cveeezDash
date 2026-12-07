import { GEMINI_THINKING_BUDGET, type SanadStructuredRequest, type SanadUsage } from '../llm/types';
import { structuredJsonSchema } from '../llm/schema';
import { sanadLog } from '../redact';

interface TariffVersion {
  id: string;
  provider: string;
  model: string | readonly string[];
  validFrom: string;
  /** Omitted for the latest rate, which remains valid until superseded. */
  validUntil?: string;
  source: string;
  checkedOn: string;
}

export interface LlmTariff extends TariffVersion {
  kind: 'llm';
  inMicroUsdPerMTok: number;
  outMicroUsdPerMTok: number;
  /** Worst-case input tokens for one image (large photos are tiled by some providers). */
  imageTokenBound: number;
  /** Worst-case input tokens per PDF page. */
  pdfPageTokenBound: number;
  /** Billable output the provider may add beyond `maxTokens` (e.g. Gemini "thinking"), reserved on top. */
  extraOutputTokenBound?: number;
  /** Long-context tier (audit B6): when the INPUT exceeds `thresholdInputTokens`, the provider bills
   * the whole request at these rates instead of the base rates (Anthropic Haiku 5.5: >100K tokens). */
  longContext?: { thresholdInputTokens: number; inMicroUsdPerMTok: number; outMicroUsdPerMTok: number };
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
    validFrom: '2026-11-19', checkedOn: '2026-11-19',
    source: 'anthropic.com pricing, DECISIONS.md 2026-11-19',
    kind: 'llm', inMicroUsdPerMTok: 100_000, outMicroUsdPerMTok: 500_000, imageTokenBound: 5_000, pdfPageTokenBound: 6_000,
    // Official Anthropic pricing (checked in the 2026-12-05 audit): prompts above 100K input tokens
    // bill at $0.50 / $2.50 per MTok — 5x the base tier. Previously this tier was not represented,
    // so a long-context call would have been reserved/settled at one fifth of its real cost.
    longContext: { thresholdInputTokens: 100_000, inMicroUsdPerMTok: 500_000, outMicroUsdPerMTok: 2_500_000 },
  },
  {
    id: 'gemini-flash-2026-11-19', provider: 'gemini-paid', model: ['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.6-flash'],
    validFrom: '2026-11-19', checkedOn: '2026-11-19',
    source: 'ai.google.dev/gemini-api/docs/pricing, DECISIONS.md 2026-11-19',
    // The moving alias uses the higher announced price to keep reservations conservative.
    // 8,000 covers a large photo tiled at 768 px (24 tiles × 258 tokens).
    // Thinking is capped by the request and reserved on top of the caller's answer budget.
    kind: 'llm', inMicroUsdPerMTok: 1_500_000, outMicroUsdPerMTok: 7_500_000, imageTokenBound: 8_000, pdfPageTokenBound: 3_000,
    extraOutputTokenBound: GEMINI_THINKING_BUDGET,
  },
  {
    id: 'groq-whisper-2026-11-21', provider: 'groq-whisper', model: 'whisper-large-v3',
    validFrom: '2026-11-21', checkedOn: '2026-11-21',
    source: 'console.groq.com/docs/speech-to-text, checked 2026-11-21',
    kind: 'audio', microUsdPerHour: 111_000, minBilledSeconds: 10,
  },
];

export function findTariff(provider: string, model: string, nowMs: number, tariffs: readonly SanadTariff[] = TARIFFS): SanadTariff | null {
  return tariffs.find((t) => t.provider === provider
    && (typeof t.model === 'string' ? t.model === model : t.model.includes(model))
    && nowMs >= Date.parse(t.validFrom) && (t.validUntil === undefined || nowMs <= Date.parse(t.validUntil))) ?? null;
}

/** A tariff with no explicit validUntil is NOT open-ended for review purposes (audit B6): it is
 * treated as expiring 90 days after it was last checked, so the expiry warning actually fires and
 * prices get re-verified quarterly. findTariff still accepts the rate — this only drives warnings. */
export const TARIFF_REVIEW_WINDOW_DAYS = 90;
export function effectiveValidUntil(t: SanadTariff): string {
  if (t.validUntil !== undefined) return t.validUntil;
  return new Date(Date.parse(t.checkedOn) + TARIFF_REVIEW_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
}

/** Pure admin diagnostic; expired rates remain flagged until reviewed. Nearest expiry comes first. */
export function tariffExpiryWarnings(nowMs: number, tariffs: readonly SanadTariff[] = TARIFFS) {
  const warningUntilMs = nowMs + 60 * 86_400_000;
  return tariffs.flatMap(t => {
    const validUntil = effectiveValidUntil(t);
    return Date.parse(validUntil) <= warningUntilMs ? [{ id: t.id, provider: t.provider, validUntil }] : [];
  }).sort((a, b) => Date.parse(a.validUntil) - Date.parse(b.validUntil));
}

function ratesForInput(tariff: LlmTariff, inputTokens: number): { inMicroUsdPerMTok: number; outMicroUsdPerMTok: number } {
  const lc = tariff.longContext;
  if (lc && inputTokens > lc.thresholdInputTokens) {
    sanadLog.warn('tariffs', 'Long-context tariff tier applied', { tariffId: tariff.id, inputTokens, thresholdInputTokens: lc.thresholdInputTokens });
    return { inMicroUsdPerMTok: lc.inMicroUsdPerMTok, outMicroUsdPerMTok: lc.outMicroUsdPerMTok };
  }
  return { inMicroUsdPerMTok: tariff.inMicroUsdPerMTok, outMicroUsdPerMTok: tariff.outMicroUsdPerMTok };
}

function positiveCost(amount: number): number | null {
  const cost = Math.max(1, Math.ceil(amount));
  return Number.isSafeInteger(cost) && amount >= 0 ? cost : null;
}

export function llmReserveMicroUsd(req: SanadStructuredRequest<unknown>, tariff: LlmTariff): number | null {
  if (req.maxTokens === undefined || !Number.isSafeInteger(req.maxTokens) || req.maxTokens <= 0) return null;
  if (req.documents?.length && (!Number.isFinite(tariff.pdfPageTokenBound) || tariff.pdfPageTokenBound <= 0)) return null;
  if ((req.documents?.length ?? 0) > 1 || req.documents?.some((doc) => !Number.isInteger(doc.pages) || doc.pages < 1 || doc.pages > 4)) return null;
  const inputBound = Buffer.byteLength(req.system, 'utf8') + Buffer.byteLength(req.user, 'utf8')
    + Buffer.byteLength(JSON.stringify(structuredJsonSchema(req)), 'utf8') + 200
    + (req.images?.length ?? 0) * tariff.imageTokenBound
    + (req.documents ?? []).reduce((sum, doc) => sum + doc.pages * tariff.pdfPageTokenBound, 0);
  const outputBound = req.maxTokens + (tariff.extraOutputTokenBound ?? 0);
  const rates = ratesForInput(tariff, inputBound);
  return positiveCost((inputBound * rates.inMicroUsdPerMTok + outputBound * rates.outMicroUsdPerMTok) / 1_000_000);
}

export function llmActualMicroUsd(usage: SanadUsage, tariff: LlmTariff): number | null {
  if (![usage.inputTokens, usage.outputTokens].every((n) => Number.isSafeInteger(n) && n >= 0)) return null;
  const rates = ratesForInput(tariff, usage.inputTokens);
  return positiveCost((usage.inputTokens * rates.inMicroUsdPerMTok + usage.outputTokens * rates.outMicroUsdPerMTok) / 1_000_000);
}

export function audioReserveMicroUsd(boundSeconds: number, tariff: AudioTariff): number | null {
  if (!Number.isFinite(boundSeconds) || boundSeconds <= 0) return null;
  return positiveCost(Math.max(boundSeconds, tariff.minBilledSeconds) * tariff.microUsdPerHour / 3_600);
}

export function audioActualMicroUsd(seconds: number, tariff: AudioTariff): number | null {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return positiveCost(Math.max(seconds, tariff.minBilledSeconds) * tariff.microUsdPerHour / 3_600);
}
