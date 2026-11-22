import { randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { reserveBudget, settleBudget, type BudgetCaps, type BudgetPool } from '../budget/ledger';
import { findTariff, llmReserveMicroUsd, llmActualMicroUsd, audioReserveMicroUsd, audioActualMicroUsd } from '../budget/tariffs';
import { SanadBudgetDenied, type SanadLlmProvider, type SanadTranscriber, type SanadProviderAnswer } from './types';
import { audioDurationBoundSeconds } from './audio-duration';
import { structuredJsonSchema } from './schema';
import { SanadProviderHttpError } from './providers/http';

export interface SanadBudgetOptions {
  db: Firestore;
  pool: BudgetPool;
  nowMs?: number;
  caps?: BudgetCaps;
}

async function reserve(options: SanadBudgetOptions, amount: number | null, nowMs: number) {
  if (amount === null) throw new SanadBudgetDenied('unbounded');
  const attemptId = randomUUID();
  const decision = await reserveBudget(options.db, { api: 'llm', pool: options.pool, amount, attemptId, nowMs, caps: options.caps });
  if (!decision.ok || !decision.period) throw new SanadBudgetDenied(decision.reason ?? 'total_cap');
  return { api: 'llm' as const, period: decision.period, attemptId };
}

/** Provider HTTP answers that mean the request was refused before any model work (never billed). */
const UNBILLED_STATUSES = new Set([400, 401, 403, 404, 413, 429, 500, 502, 503, 529]);
export function unbilledRefusal(err: unknown): boolean {
  return err instanceof SanadProviderHttpError && UNBILLED_STATUSES.has(err.status);
}

export function withLlmBudget(provider: SanadLlmProvider, options: SanadBudgetOptions): SanadLlmProvider {
  return {
    ...provider,
    budgeted: true,
    async structured(req) {
      const snapshot = { ...req, images: req.images?.map((image) => ({ ...image })),
        documents: req.documents?.map((document) => ({ ...document })),
        jsonSchema: JSON.parse(JSON.stringify(structuredJsonSchema(req))) as Record<string, unknown> };
      const nowMs = options.nowMs ?? Date.now();
      const tariff = findTariff(provider.id, provider.model, nowMs);
      if (!tariff || tariff.kind !== 'llm') throw new SanadBudgetDenied('no_tariff');
      const reservation = await reserve(options, llmReserveMicroUsd(snapshot, tariff), nowMs);
      let answer: SanadProviderAnswer | null;
      try {
        answer = await provider.structured(snapshot);
      } catch (err) {
        // An explicit refusal (overloaded, rate-limited, rejected) is not billed: release it. A timeout or a
        // 504 is ambiguous and keeps the whole reservation.
        await settleBudget(options.db, { ...reservation, actual: unbilledRefusal(err) ? 0 : null });
        throw err;
      }
      await settleBudget(options.db, { ...reservation, actual: answer?.usage ? llmActualMicroUsd(answer.usage, tariff) : null });
      return answer;
    },
  };
}

export function withAudioBudget(transcriber: SanadTranscriber, options: SanadBudgetOptions): SanadTranscriber {
  return {
    ...transcriber,
    budgeted: true,
    async transcribe(req) {
      const snapshot = { ...req, bytes: Uint8Array.from(req.bytes) };
      const nowMs = options.nowMs ?? Date.now();
      const tariff = findTariff(transcriber.id, transcriber.model, nowMs);
      if (!tariff || tariff.kind !== 'audio') throw new SanadBudgetDenied('no_tariff');
      const bound = audioDurationBoundSeconds(snapshot.bytes, snapshot.mimeType);
      if (bound === null) throw new SanadBudgetDenied('unbounded_audio');
      const seconds = Math.max(snapshot.durationBoundSeconds, bound);
      const reservation = await reserve(options, audioReserveMicroUsd(seconds, tariff), nowMs);
      let answer: Awaited<ReturnType<SanadTranscriber['transcribe']>>;
      try {
        answer = await transcriber.transcribe(snapshot);
      } catch (err) {
        await settleBudget(options.db, { ...reservation, actual: unbilledRefusal(err) ? 0 : null });
        throw err;
      }
      await settleBudget(options.db, { ...reservation, actual: answer?.durationSeconds != null ? audioActualMicroUsd(answer.durationSeconds, tariff) : null });
      return answer;
    },
  };
}
