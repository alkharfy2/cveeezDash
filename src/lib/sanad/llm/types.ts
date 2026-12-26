/**
 * Sanad's AI boundary. Every Sanad prompt goes through `callStructured` (text, images) or
 * `transcribeAudio` (voice), never a provider SDK directly, so these rules hold in one place:
 *
 *  1. Customer data (CVs, profiles, voice, photos, matching, tailoring) only reaches providers
 *     that contractually don't train on it AND are on `CUSTOMER_DATA_PROVIDERS` — Anthropic,
 *     paid Gemini, Groq Whisper (docs/sanad/DECISIONS.md #1, #8, #17). A refused provider is
 *     skipped before any input is sent, including on fallback.
 *  2. A provider's answer is re-validated against the caller's zod schema here, whatever the
 *     provider claims, and anything invalid counts as no answer.
 *  3. Spend: wrap providers with `withLlmBudget` / `withAudioBudget` (budgeted.ts) so every
 *     attempt reserves its worst case first; cap denials surface as `budget_exhausted`, store failures as `unavailable`.
 *
 * Test doubles (`testOnly`) are refused whenever NODE_ENV is "production".
 */
import { createHash } from 'node:crypto';
import type { z } from 'zod';
import { sanadLog } from '../redact';
import { SanadProviderHttpError, SanadProviderParseError } from './providers/http';

/** Published job posts are public; anything about an applicant is customer data. */
export type SanadDataClass = 'public' | 'customer';
export type SanadEnv = Record<string, string | undefined>;
export const CUSTOMER_DATA_PROVIDERS = ['anthropic', 'gemini-paid', 'groq-whisper'] as const;

export interface SanadStructuredRequest<T> {
  /** For logs and cost attribution. */
  label: string;
  /** Who the request is for, only to keep one customer with one model while two are compared. It is never sent to a provider. */
  splitKey?: string;
  system: string;
  user: string;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  /** Detached wire schema captured before a budget reservation can suspend the request. */
  jsonSchema?: Readonly<Record<string, unknown>>;
  dataClass: SanadDataClass;
  maxTokens?: number;
  /** Gemini thinking tokens below the default cap, for short answers; the ledger still reserves the full cap. */
  thinkingBudget?: number;
  /** The system text is the same for everybody and holds no customer data, so a provider may keep it cached on its side. 'claude': on Claude only, where the cache
   * costs a quarter of one reading and lives five minutes; Gemini's is rented by the hour. */
  cacheSystem?: true | 'claude';
  /** Give up on this request after so long (default 60 s): the caller has another answer ready. */
  timeoutMs?: number;
  /** A customer is waiting: the answer comes back first and its bill is booked right after. The worst case was reserved before the call either way. */
  settleLater?: true;
  images?: { mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; base64: string }[];
  documents?: { mimeType: 'application/pdf'; base64: string; pages: number }[];
}

/** Everything the request made the provider bill. A request that starts a prompt cache also reports the cache's warm-up call. */
export interface SanadUsage {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** The part of `inputTokens` read from a prompt cache. */
  cachedInputTokens?: number;
  /** Tokens written to a new prompt cache, on top of `inputTokens`. */
  cacheWriteTokens?: number;
  /** Cache storage bought: tokens × hours. */
  cacheTokenHours?: number;
}

export type SanadNoAnswerReason = 'max_tokens' | 'unparseable';
/** Gemini counts thinking inside maxOutputTokens; the adapter caps it and the tariff reserves it (tariffs may not import adapters). */
export const GEMINI_THINKING_BUDGET = 512;

export interface SanadProviderAnswer {
  /** Raw JSON is validated at this boundary, regardless of provider guarantees. */
  json: unknown;
  usage?: SanadUsage;
  noAnswer?: true;
  reason?: SanadNoAnswerReason;
}

interface ProviderIdentity {
  id: string;
  model: string;
  /** True means the provider may train on the inputs it receives. */
  trainsOnInputs: boolean;
  /** Test doubles must never answer production requests. */
  testOnly?: boolean;
  readonly budgeted?: boolean;
}

export interface SanadLlmProvider extends ProviderIdentity {
  structured(req: SanadStructuredRequest<unknown>): Promise<SanadProviderAnswer | null>;
}

export interface SanadAudioRequest {
  bytes: Uint8Array;
  mimeType: string;
  durationBoundSeconds: number;
}

export interface SanadTranscriber extends ProviderIdentity {
  transcribe(req: SanadAudioRequest): Promise<{ text: string; durationSeconds: number | null } | null>;
}

export class SanadBudgetDenied extends Error {
  constructor(public readonly reason: string) {
    super(`Sanad budget denied: ${reason}`);
    this.name = 'SanadBudgetDenied';
  }
}

export type SanadLlmError = 'no_provider' | 'unavailable' | 'invalid_output' | 'invalid_request' | 'budget_exhausted';
export type SanadAttempt = { provider: string; outcome: 'ok' | 'null' | 'threw' | 'invalid' | 'skipped' | 'budget'; reason?: SanadNoAnswerReason };

export interface SanadStructuredResult<T> {
  value: T | null;
  usage: SanadUsage[];
  error?: SanadLlmError;
  attempts: SanadAttempt[];
}

export function providerRefusal(
  p: Pick<ProviderIdentity, 'id' | 'trainsOnInputs' | 'testOnly' | 'budgeted'>,
  dataClass: SanadDataClass,
  env: SanadEnv = process.env,
): string | null {
  if (p.testOnly && (env.NODE_ENV === 'production' || process.env.NODE_ENV === 'production')) return 'test provider in production';
  if (!p.testOnly && !p.budgeted) return 'provider is not budgeted';
  if (dataClass === 'customer') {
    if (p.trainsOnInputs) return 'provider may train on customer data';
    if (!p.testOnly && !CUSTOMER_DATA_PROVIDERS.some((id) => id === p.id)) return 'provider not on the customer-data allowlist';
  }
  return null;
}

function exhaustedError(eligible: number, budgets: number, sawInvalid = false): SanadLlmError {
  return eligible === 0 ? 'no_provider' : budgets === eligible ? 'budget_exhausted' : sawInvalid ? 'invalid_output' : 'unavailable';
}

/** Only fixed classifications and HTTP status codes may leave the customer-data boundary. */
function providerFailureDetail(provider: string, err: unknown) {
  const errorClass = err instanceof SanadBudgetDenied ? 'budget_store'
    : err instanceof SanadProviderHttpError ? 'http'
    : err instanceof SanadProviderParseError ? 'parse'
    : err instanceof Error ? 'error' : 'unknown';
  const status = err instanceof SanadProviderHttpError && Number.isInteger(err.status) && err.status >= 100 && err.status <= 599
    ? err.status : undefined;
  return { provider, errorClass, ...(status !== undefined ? { status } : {}) };
}

/** Share of customers whose request goes to Claude Haiku before Gemini, by request label (0 to 1). A task enters this list only with a passing eval on
 * that model (scripts/sanad-evals, DECISIONS #153). On every other task Claude is the last resort: better than telling a customer to wait.
 * Half and half is the comparison the owner asked for (#155); when one model wins, set 1 or remove the line. */
export const CLAUDE_SHARE: Readonly<Record<string, number>> = { 'sanad.sales-answer': 0.5 };
/** The same customer always gets the same model. Without a key to split by, only a whole share moves. */
export function claudeFirst(label: string, splitKey?: string, shares: Readonly<Record<string, number>> = CLAUDE_SHARE): boolean {
  const share = shares[label] ?? 0;
  return share >= 1 || share > 0 && !!splitKey && createHash('sha256').update(`${label}:${splitKey}`).digest().readUInt32BE(0) / 2 ** 32 < share;
}
export function providerOrder<P extends { id: string }>(providers: readonly P[], first: boolean): P[] {
  const claude = providers.filter(p => p.id === 'anthropic'), others = providers.filter(p => p.id !== 'anthropic');
  return first ? [...claude, ...others] : [...others, ...claude];
}

/** Every fallback goes through the same refusal and budget-denial handling. */
export async function callStructured<T>(
  providers: readonly SanadLlmProvider[],
  req: SanadStructuredRequest<T>,
  env: SanadEnv = process.env,
): Promise<SanadStructuredResult<T>> {
  const usage: SanadUsage[] = [];
  const attempts: SanadAttempt[] = [];
  if ((req.images?.length ?? 0) > 3) return { value: null, usage, attempts, error: 'invalid_request' };
  if ((req.documents?.length ?? 0) > 1 || req.documents?.some((doc) => !Number.isInteger(doc.pages) || doc.pages < 1 || doc.pages > 4)) {
    return { value: null, usage, attempts, error: 'invalid_request' };
  }
  let sawInvalid = false;
  let eligible = 0;
  let budgets = 0;
  for (const p of providerOrder(providers, claudeFirst(req.label, req.splitKey))) {
    const dataClass = req.images?.length || req.documents?.length ? 'customer' : req.dataClass;
    if (providerRefusal(p, dataClass, env)) {
      attempts.push({ provider: p.id, outcome: 'skipped' });
      continue;
    }
    eligible++;
    let answer: SanadProviderAnswer | null;
    try {
      answer = await p.structured(req as SanadStructuredRequest<unknown>);
    } catch (err) {
      if (err instanceof SanadBudgetDenied && err.reason !== 'store_error') {
        budgets++;
        attempts.push({ provider: p.id, outcome: 'budget' });
      } else {
        sanadLog.warn('llm', 'provider failed', providerFailureDetail(p.id, err));
        attempts.push({ provider: p.id, outcome: 'threw' });
      }
      continue;
    }
    if (answer?.usage) usage.push(answer.usage);
    if (!answer || answer.noAnswer || answer.json == null || (typeof answer.json === 'string' && !answer.json.trim())) {
      attempts.push({ provider: p.id, outcome: 'null', ...(answer?.reason ? { reason: answer.reason } : {}) });
      continue;
    }
    const parsed = req.schema.safeParse(answer.json);
    if (!parsed.success) {
      sawInvalid = true;
      attempts.push({ provider: p.id, outcome: 'invalid' });
      continue;
    }
    attempts.push({ provider: p.id, outcome: 'ok' });
    return { value: parsed.data, usage, attempts };
  }
  return { value: null, usage, attempts, error: exhaustedError(eligible, budgets, sawInvalid) };
}

export interface SanadTranscriptionResult {
  text: string | null;
  durationSeconds: number | null;
  attempts: SanadAttempt[];
  error?: SanadLlmError;
}

/** Audio is always customer data, including on fallback. */
export async function transcribeAudio(
  transcribers: readonly SanadTranscriber[],
  req: SanadAudioRequest,
  env: SanadEnv = process.env,
): Promise<SanadTranscriptionResult> {
  const attempts: SanadAttempt[] = [];
  let eligible = 0;
  let budgets = 0;
  for (const t of transcribers) {
    if (providerRefusal(t, 'customer', env)) {
      attempts.push({ provider: t.id, outcome: 'skipped' });
      continue;
    }
    eligible++;
    try {
      const answer = await t.transcribe(req);
      if (!answer || !answer.text.trim()) {
        attempts.push({ provider: t.id, outcome: 'null' });
        continue;
      }
      attempts.push({ provider: t.id, outcome: 'ok' });
      return { ...answer, attempts };
    } catch (err) {
      if (err instanceof SanadBudgetDenied && err.reason !== 'store_error') {
        budgets++;
        attempts.push({ provider: t.id, outcome: 'budget' });
      } else {
        sanadLog.warn('audio', 'provider failed', providerFailureDetail(t.id, err));
        attempts.push({ provider: t.id, outcome: 'threw' });
      }
    }
  }
  return { text: null, durationSeconds: null, attempts, error: exhaustedError(eligible, budgets) };
}
