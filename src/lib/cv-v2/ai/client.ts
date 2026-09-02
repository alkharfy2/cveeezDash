'use client';

/**
 * Client-side AI invocation shim for cv-v2.
 *
 * Panels used to import the `'use server'` flow functions directly, which made
 * them unauthenticated, unmetered server-action endpoints. They now import the
 * same-named functions from here instead; each one POSTs to the single guarded
 * route `/api/cv-v2/ai` with a Firebase ID token. The flow modules are no
 * longer referenced by any client component, so Next.js stops exposing them as
 * raw actions.
 *
 * Signatures are intentionally identical to the original flows, so call sites
 * only change their import path. Output types are re-exported from the flows
 * (type-only — no server code is bundled).
 */

import { auth } from '@/firebase/config';

import type { GenerateSummaryInput, GenerateSummaryOutput } from '@/ai/flows/cv-v2-generate-summary';
import type { EnhanceBulletInput, EnhanceBulletOutput } from '@/ai/flows/cv-v2-enhance-bullet';
import type { TranslateInput, TranslateOutput } from '@/ai/flows/cv-v2-translate-text';
import type { AuditInput, AuditOutput } from '@/ai/flows/cv-v2-audit-resume';
import type { CoverLetterInput, CoverLetterOutput } from '@/ai/flows/cv-v2-generate-cover-letter';
import type { AtsMatchInput, AtsMatchOutput } from '@/ai/flows/cv-v2-ats-match';
import type { SuggestSkillsInput, SuggestSkillsOutput } from '@/ai/flows/cv-v2-suggest-skills';
import type { CommandEditInput } from '@/ai/flows/cv-v2-command-edit';
import type { CommandEditOutput } from '@/lib/cv-v2/ai/command-ops';
import type { EnrichInput, EnrichOutput } from '@/lib/cv-v2/ai/enrich-plan';

export type {
  GenerateSummaryInput, GenerateSummaryOutput,
  EnhanceBulletInput, EnhanceBulletOutput,
  TranslateInput, TranslateOutput,
  AuditInput, AuditOutput,
  CoverLetterInput, CoverLetterOutput,
  AtsMatchInput, AtsMatchOutput,
  SuggestSkillsInput, SuggestSkillsOutput,
  CommandEditInput, CommandEditOutput,
  EnrichInput, EnrichOutput,
};

/** Enrich also returns `truncatedBullets` (the route appends it post-flow). */
export type EnrichResult = EnrichOutput & { truncatedBullets: number };

/**
 * Typed error thrown by every AI client call. Carries the SERVER's error CODE
 * (`quota_exceeded`, `rate_limited`, `feature_locked`, `ai_timeout`, …) so the
 * editor's classifier (`inline-ai-error.ts`) can branch on a stable machine
 * signal instead of sniffing localized display strings. `message` stays the
 * friendly bilingual copy, so any legacy `e.message` consumer keeps working.
 */
export class AiClientError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number, message?: string) {
    super(message ?? messageFor(code, status));
    this.name = 'AiClientError';
    this.code = code;
    this.status = status;
  }
}

/** Maps a route error code to a bilingual, user-readable message. */
function messageFor(code: string, status: number): string {
  switch (code) {
    case 'auth_required':
    case 'invalid_token':
      return 'سجّل الدخول لاستخدام أدوات الذكاء الاصطناعي · Sign in to use AI tools';
    case 'feature_locked':
      return 'هذه الأداة متاحة في خطة Pro · This tool is available on Pro';
    case 'quota_exceeded':
      return 'انتهى رصيدك الشهري من استدعاءات الذكاء الاصطناعي · Monthly AI limit reached';
    case 'rate_limited':
      return 'محاولات كثيرة، انتظر قليلًا ثم حاول · Too many requests, please wait';
    case 'input_too_large':
      return 'المحتوى كبير جدًا · Content is too large';
    case 'timeout':
    case 'ai_timeout':
      return 'استغرق الطلب وقتًا أطول من المتوقع — حاول مرة أخرى · The request took too long — please try again';
    case 'media_unsupported':
      return 'خدمة تحليل الملفات مشغولة حالياً — جرب بعد دقايق · The file-analysis service is busy — try again in a few minutes';
    default:
      return status >= 500
        ? 'تعذّر إكمال الطلب، حاول مرة أخرى · Could not complete the request, try again'
        : 'حدث خطأ غير متوقع · An unexpected error occurred';
  }
}

/**
 * Total client-side budget per AI call.
 *
 * Must stay ABOVE the server's own deadline (90s in /api/cv-v2/ai), or the
 * browser gives up on a request the server is still working on and the user
 * sees a timeout for a call that was about to succeed. At 60s against a 45s
 * server deadline that headroom was 15s; the server budget has since grown to
 * fit a six-key rotation plus a cross-provider fallback, and this grew with it.
 * Past this point the connection itself is wedged.
 */
const CALL_TIMEOUT_MS = 100_000;

async function callFlow<TOut>(flow: string, input: unknown): Promise<TOut> {
  const user = auth.currentUser;
  if (!user) {
    throw new AiClientError('auth_required', 401);
  }
  const token = await user.getIdToken();
  let res: Response;
  try {
    res = await fetch('/api/cv-v2/ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ flow, input }),
      // Hard client-side timeout — without it a wedged connection left panels
      // spinning forever with no way to surface a retry.
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch (e) {
    if (e instanceof DOMException && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      throw new AiClientError('timeout', 0);
    }
    throw e;
  }
  if (!res.ok) {
    let code = 'ai_failed';
    try {
      const j = await res.json();
      if (j?.error) code = String(j.error);
    } catch {
      /* non-JSON error body */
    }
    throw new AiClientError(code, res.status);
  }
  const j = await res.json();
  return j.data as TOut;
}

export function cvV2GenerateSummary(input: GenerateSummaryInput): Promise<GenerateSummaryOutput> {
  return callFlow('generate-summary', input);
}
export function cvV2EnhanceBullet(input: EnhanceBulletInput): Promise<EnhanceBulletOutput> {
  return callFlow('enhance-bullet', input);
}
export function cvV2TranslateText(input: TranslateInput): Promise<TranslateOutput> {
  return callFlow('translate', input);
}
export function cvV2AuditResume(input: AuditInput): Promise<AuditOutput> {
  return callFlow('audit', input);
}
export function cvV2GenerateCoverLetter(input: CoverLetterInput): Promise<CoverLetterOutput> {
  return callFlow('cover-letter', input);
}
export function cvV2AtsMatch(input: AtsMatchInput): Promise<AtsMatchOutput> {
  return callFlow('ats-match', input);
}
export function cvV2SuggestSkills(input: SuggestSkillsInput): Promise<SuggestSkillsOutput> {
  return callFlow('suggest-skills', input);
}
export function cvV2CommandEdit(input: CommandEditInput): Promise<CommandEditOutput> {
  return callFlow('command-edit', input);
}
export function cvV2EnrichCv(input: EnrichInput): Promise<EnrichResult> {
  return callFlow('enrich', input);
}

// ============================================================
// Streaming variant — Phase B
// ============================================================

/**
 * Mirror of `EnrichProgressEvent` from `lib/cv-v2/ai/enrich-stream.ts`.
 * Duplicated here because the server file is server-only (Firebase Admin
 * imports) and can't be imported by client modules. Keep the shapes in sync.
 */
export type EnrichStreamEvent =
  | { kind: 'started'; total: number }
  | { kind: 'summary-done'; ok: boolean }
  | { kind: 'skills-done'; ok: boolean; count: number }
  | { kind: 'bullet-done'; experienceId: string; bulletId: string; ok: boolean }
  | { kind: 'done'; payload: EnrichResult }
  | { kind: 'error'; message: string };

/**
 * NDJSON-streaming variant of cvV2EnrichCv. Fires onEvent per progress
 * message from the server (started → N × done events → final `done` with
 * the full payload). Resolves with the EnrichResult once the stream ends.
 *
 * Auth + quota errors come back as a normal JSON body (status >= 400) BEFORE
 * the stream opens, so they're surfaced via thrown Error like the non-
 * streaming path. Mid-stream `error` events also become a thrown Error.
 */
export async function cvV2EnrichCvStream(
  input: EnrichInput,
  onEvent: (event: EnrichStreamEvent) => void,
): Promise<EnrichResult> {
  const user = auth.currentUser;
  if (!user) {
    throw new AiClientError('auth_required', 401);
  }
  const token = await user.getIdToken();
  const res = await fetch('/api/cv-v2/enrich-stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ input }),
  });

  if (!res.ok) {
    let code = 'ai_failed';
    try {
      const j = await res.json();
      if (j?.error) code = String(j.error);
    } catch {
      /* non-JSON error body */
    }
    throw new AiClientError(code, res.status);
  }

  if (!res.body) {
    throw new AiClientError('ai_failed', 500);
  }

  // Read NDJSON line-by-line. `buf` holds the partial line we're assembling
  // (chunks don't always end on a newline boundary).
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let finalPayload: EnrichResult | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let event: EnrichStreamEvent;
      try {
        event = JSON.parse(line) as EnrichStreamEvent;
      } catch {
        continue; // ignore garbage lines — never let one bad event abort the stream
      }
      onEvent(event);
      if (event.kind === 'done') {
        finalPayload = event.payload;
      } else if (event.kind === 'error') {
        // The server sends a fixed error CODE (never a raw message) on the
        // stream — 'ai_failed' or 'ai_timeout'.
        throw new AiClientError(event.message, 500);
      }
    }
  }
  // Drain any trailing partial line.
  if (buf.trim()) {
    try {
      const event = JSON.parse(buf.trim()) as EnrichStreamEvent;
      onEvent(event);
      if (event.kind === 'done') finalPayload = event.payload;
    } catch {
      /* ignore */
    }
  }

  if (!finalPayload) {
    throw new AiClientError('ai_failed', 500);
  }
  return finalPayload;
}
