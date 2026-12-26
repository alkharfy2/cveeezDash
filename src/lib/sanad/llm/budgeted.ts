import { randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { reserveBudget, settleBudget, periodKey, DEFAULT_CAPS, type BudgetCaps, type BudgetPool } from '../budget/ledger';
import { alertBudget, alertNoCredit } from '../ops/budget-alerts';
import type { OpsAlertDeps } from '../ops/alert';
import { findTariff, llmReserveMicroUsd, llmActualMicroUsd, audioReserveMicroUsd, audioActualMicroUsd } from '../budget/tariffs';
import { SanadBudgetDenied, type SanadLlmProvider, type SanadTranscriber, type SanadProviderAnswer } from './types';
import { audioDurationBoundSeconds } from './audio-duration';
import { structuredJsonSchema } from './schema';
import { SanadProviderHttpError } from './providers/http';
import { sanadLog } from '../redact';

export interface SanadBudgetOptions {
  db: Firestore;
  pool: BudgetPool;
  nowMs?: number;
  /** Read at each provider attempt, so a fallback after midnight books the new period (wins over nowMs). */
  clock?: () => number;
  caps?: BudgetCaps;
  alertDeps?: Omit<OpsAlertDeps, 'db'>;
}

async function deny(options: SanadBudgetOptions, reason: string, nowMs: number): Promise<never> {
  await alertBudget({ db: options.db, ...options.alertDeps }, { api: 'llm', reason,
    period: periodKey(nowMs, options.caps?.anchorDay ?? DEFAULT_CAPS.llm.anchorDay) });
  throw new SanadBudgetDenied(reason);
}

async function reserve(options: SanadBudgetOptions, amount: number | null, nowMs: number, providerId: string, task: string) {
  if (amount === null) return deny(options, 'unbounded', nowMs);
  const attemptId = randomUUID();
  const decision = await reserveBudget(options.db, { api: 'llm', pool: options.pool, amount, attemptId, nowMs, caps: options.caps, provider: providerId, task, alertDeps: options.alertDeps });
  if (!decision.ok || !decision.period) throw new SanadBudgetDenied(decision.reason ?? 'total_cap');
  return { api: 'llm' as const, period: decision.period, attemptId };
}

/** B8: a failed settle must never be swallowed silently — an unsettled reservation leaks its amount
 * from the period cap forever. settleBudget is idempotent, so retry once; if it still does not
 * confirm, raise a loud Ops error (the reservation stays visibly stuck instead of vanishing). */
async function settleOrAlert(options: SanadBudgetOptions,
  reservation: { api: 'llm'; period: string; attemptId: string }, actual: number | null): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (await settleBudget(options.db, { ...reservation, actual, alertDeps: options.alertDeps })) return;
    } catch { /* settleBudget reports its own failures; the retry below is the recovery path */ }
  }
  sanadLog.error('budget', 'Budget settle unconfirmed after retry — reservation may be stuck', {
    api: reservation.api, period: reservation.period, attemptId: reservation.attemptId,
  });
}

/** Bills still being booked after their answer was returned (`settleLater`). A script waits for them before it exits. */
const booking = new Set<Promise<void>>();
export const llmBillsBooked = async (): Promise<void> => { await Promise.all(booking); };

/** Provider HTTP answers that mean the request was refused before any model work (never billed). 402: the prepaid balance is empty
 * (2026-12-23); each such call kept its whole reservation and ate the month's cap for nothing. */
const UNBILLED_STATUSES = new Set([400, 401, 402, 403, 404, 413, 429]);
export function unbilledRefusal(err: unknown): boolean {
  return err instanceof SanadProviderHttpError && UNBILLED_STATUSES.has(err.status);
}

/** An empty balance stops every CV and every answer until a person pays: they hear of it at once, not from the customers. */
async function noteRefusal(options: SanadBudgetOptions, provider: string, err: unknown, nowMs: number): Promise<void> {
  if (err instanceof SanadProviderHttpError && err.status === 402) await alertNoCredit({ db: options.db, ...options.alertDeps }, { provider, nowMs });
}

export function withLlmBudget(provider: SanadLlmProvider, options: SanadBudgetOptions): SanadLlmProvider {
  return {
    ...provider,
    budgeted: true,
    async structured(req) {
      const snapshot = { ...req, images: req.images?.map((image) => ({ ...image })),
        documents: req.documents?.map((document) => ({ ...document })),
        jsonSchema: JSON.parse(JSON.stringify(structuredJsonSchema(req))) as Record<string, unknown> };
      const nowMs = options.clock?.() ?? options.nowMs ?? Date.now();
      const tariff = findTariff(provider.id, provider.model, nowMs);
      if (!tariff || tariff.kind !== 'llm') return deny(options, 'no_tariff', nowMs);
      const reservation = await reserve(options, llmReserveMicroUsd(snapshot, tariff), nowMs, provider.id, req.label);
      let answer: SanadProviderAnswer | null;
      try {
        answer = await provider.structured(snapshot);
      } catch (err) {
        // Definite request rejections release the reservation. Timeouts and generic server errors
        // may follow billable work, so keep the whole reservation.
        await settleOrAlert(options, reservation, unbilledRefusal(err) ? 0 : null);
        await noteRefusal(options, provider.id, err, nowMs);
        throw err;
      }
      const booked = settleOrAlert(options, reservation, answer?.usage ? llmActualMicroUsd(answer.usage, tariff) : null);
      if (req.settleLater) { booking.add(booked); void booked.finally(() => booking.delete(booked)); } else await booked;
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
      const nowMs = options.clock?.() ?? options.nowMs ?? Date.now();
      const tariff = findTariff(transcriber.id, transcriber.model, nowMs);
      if (!tariff || tariff.kind !== 'audio') return deny(options, 'no_tariff', nowMs);
      const bound = audioDurationBoundSeconds(snapshot.bytes, snapshot.mimeType);
      if (bound === null) return deny(options, 'unbounded_audio', nowMs);
      const seconds = Math.max(snapshot.durationBoundSeconds, bound);
      const reservation = await reserve(options, audioReserveMicroUsd(seconds, tariff), nowMs, transcriber.id, options.pool === 'free' ? 'sanad.voice-free' : 'sanad.voice');
      let answer: Awaited<ReturnType<SanadTranscriber['transcribe']>>;
      try {
        answer = await transcriber.transcribe(snapshot);
      } catch (err) {
        await settleOrAlert(options, reservation, unbilledRefusal(err) ? 0 : null);
        await noteRefusal(options, transcriber.id, err, nowMs);
        throw err;
      }
      await settleOrAlert(options, reservation, answer?.durationSeconds != null ? audioActualMicroUsd(answer.durationSeconds, tariff) : null);
      return answer;
    },
  };
}
