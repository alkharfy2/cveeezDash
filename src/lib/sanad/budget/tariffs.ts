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
  /** Input read from a prompt cache; omitted = billed like any other input. */
  cachedInMicroUsdPerMTok?: number;
  /** Prompt-cache storage, per 1M tokens per hour. Omitted = unknown: usage that bought storage cannot be priced. */
  cacheMicroUsdPerMTokHour?: number;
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

const GEMINI_FLASH = {
  provider: 'gemini-paid', model: ['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.6-flash'],
  checkedOn: '2026-12-23', source: 'ai.google.dev/gemini-api/docs/pricing, checked 2026-12-23',
  // 8,000 covers a large photo tiled at 768 px (24 tiles × 258 tokens).
  // Thinking is capped by the request and reserved on top of the caller's answer budget.
  kind: 'llm', imageTokenBound: 8_000, pdfPageTokenBound: 3_000, extraOutputTokenBound: GEMINI_THINKING_BUDGET,
} as const;

export const TARIFFS: readonly SanadTariff[] = [
  {
    id: 'anthropic-haiku-2026-11-19', provider: 'anthropic', model: 'claude-haiku-5-5',
    validFrom: '2026-11-19', checkedOn: '2026-11-19',
    source: 'anthropic.com pricing, DECISIONS.md 2026-11-19',
    kind: 'llm', inMicroUsdPerMTok: 100_000, outMicroUsdPerMTok: 500_000, imageTokenBound: 5_000, pdfPageTokenBound: 6_000,
    // platform.claude.com/docs prompt caching, checked 2026-12-26: a cache read costs a tenth of the input price.
    cachedInMicroUsdPerMTok: 10_000,
    // Official Anthropic pricing (checked in the 2026-12-05 audit): prompts above 100K input tokens
    // bill at $0.50 / $2.50 per MTok — 5x the base tier. Previously this tier was not represented,
    // so a long-context call would have been reserved/settled at one fifth of its real cost.
    longContext: { thresholdInputTokens: 100_000, inMicroUsdPerMTok: 500_000, outMicroUsdPerMTok: 2_500_000 },
  },
  // Google doubles the price on 2027-01-01; the ledger switches a day early, so no time zone or late bill is under-counted.
  {
    ...GEMINI_FLASH, id: 'gemini-flash-2026-11-19', validFrom: '2026-11-19', validUntil: '2026-12-30T23:59:59.999Z',
    inMicroUsdPerMTok: 750_000, outMicroUsdPerMTok: 3_750_000, cachedInMicroUsdPerMTok: 75_000, cacheMicroUsdPerMTokHour: 500_000,
  },
  {
    ...GEMINI_FLASH, id: 'gemini-flash-2026-12-31', validFrom: '2026-12-31',
    inMicroUsdPerMTok: 1_500_000, outMicroUsdPerMTok: 7_500_000, cachedInMicroUsdPerMTok: 150_000, cacheMicroUsdPerMTokHour: 1_000_000,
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

/** A price that ends where the next one starts, for every model it covers, needs nobody's attention. */
function hasSuccessor(t: SanadTariff, tariffs: readonly SanadTariff[]): boolean {
  if (t.validUntil === undefined) return false;
  const endMs = Date.parse(t.validUntil);
  return (typeof t.model === 'string' ? [t.model] : t.model).every((model) => {
    const next = findTariff(t.provider, model, endMs + 1, tariffs);
    return next !== null && Date.parse(next.validFrom) > endMs;
  });
}

/** Pure admin diagnostic; expired rates remain flagged until reviewed. Nearest expiry comes first. */
export function tariffExpiryWarnings(nowMs: number, tariffs: readonly SanadTariff[] = TARIFFS) {
  const warningUntilMs = nowMs + 60 * 86_400_000;
  return tariffs.flatMap(t => {
    const validUntil = effectiveValidUntil(t);
    return Date.parse(validUntil) <= warningUntilMs && !hasSuccessor(t, tariffs) ? [{ id: t.id, provider: t.provider, validUntil }] : [];
  }).sort((a, b) => Date.parse(a.validUntil) - Date.parse(b.validUntil));
}

function ratesForInput(tariff: LlmTariff, inputTokens: number): { inMicroUsdPerMTok: number; outMicroUsdPerMTok: number; cachedInMicroUsdPerMTok?: number } {
  const lc = tariff.longContext;
  if (lc && inputTokens > lc.thresholdInputTokens) {
    sanadLog.warn('tariffs', 'Long-context tariff tier applied', { tariffId: tariff.id, inputTokens, thresholdInputTokens: lc.thresholdInputTokens });
    return { inMicroUsdPerMTok: lc.inMicroUsdPerMTok, outMicroUsdPerMTok: lc.outMicroUsdPerMTok };
  }
  return tariff;
}

function positiveCost(amount: number): number | null {
  const cost = Math.max(1, Math.ceil(amount));
  return Number.isSafeInteger(cost) && amount >= 0 ? cost : null;
}

/** Full price for every byte of prompt, as if nothing were cached. A byte bounds a token, and real prompts run at 3+ bytes per token:
 * that slack also pays for a request that starts a prompt cache (writing, one hour and the warm-up add about 1.8 × its cached part). */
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
  const { inputTokens, outputTokens, cachedInputTokens: cached = 0, cacheWriteTokens: written = 0, cacheTokenHours: stored = 0 } = usage;
  if (![inputTokens, outputTokens, cached, written, stored].every((n) => Number.isSafeInteger(n) && n >= 0) || cached > inputTokens) return null;
  // null keeps the whole reservation as spent: better than storage nobody counted.
  if (stored > 0 && tariff.cacheMicroUsdPerMTokHour === undefined) return null;
  const rates = ratesForInput(tariff, inputTokens);
  return positiveCost(((inputTokens - cached + written) * rates.inMicroUsdPerMTok + cached * (rates.cachedInMicroUsdPerMTok ?? rates.inMicroUsdPerMTok)
    + outputTokens * rates.outMicroUsdPerMTok + stored * (tariff.cacheMicroUsdPerMTokHour ?? 0)) / 1_000_000);
}

export function audioReserveMicroUsd(boundSeconds: number, tariff: AudioTariff): number | null {
  if (!Number.isFinite(boundSeconds) || boundSeconds <= 0) return null;
  return positiveCost(Math.max(boundSeconds, tariff.minBilledSeconds) * tariff.microUsdPerHour / 3_600);
}

export function audioActualMicroUsd(seconds: number, tariff: AudioTariff): number | null {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return positiveCost(Math.max(seconds, tariff.minBilledSeconds) * tariff.microUsdPerHour / 3_600);
}
