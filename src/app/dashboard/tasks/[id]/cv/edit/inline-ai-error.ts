/**
 * Shared classifier for the editor's INLINE AI touchpoints (summary generate,
 * per-bullet enhance, field auto-translate). Maps a caught error to friendly
 * bilingual copy plus a `kind` so callers can decide whether to offer a Retry
 * button (transient/generic) or route to the paywall (quota).
 *
 * Classification order:
 *   1. The typed `code` carried by `AiClientError` (the AI client attaches the
 *      SERVER's error code to every throw) — a stable machine signal.
 *   2. Legacy string sniffing over `e.message` — kept as a fallback for errors
 *      that didn't come through the AI client (network TypeError, other libs).
 * Sniffing localized display strings used to be the ONLY path, which sent
 * `rate_limited` and `feature_locked` to the generic "حصل خطأ" branch.
 */

export type InlineAiErrorKind = 'quota' | 'transient' | 'generic';

export interface InlineAiError {
  kind: InlineAiErrorKind;
  /** Friendly, bilingual, user-facing copy. */
  message: { ar: string; en: string };
}

const QUOTA_RESULT: InlineAiError = {
  kind: 'quota',
  message: {
    ar: 'وصلت للحد الشهري من طلبات الذكاء الاصطناعي.',
    en: "You've reached your monthly AI limit.",
  },
};

const RATE_LIMIT_RESULT: InlineAiError = {
  kind: 'transient',
  message: {
    ar: 'محاولات كثيرة ورا بعض — استنى دقيقة وحاول تاني.',
    en: 'Too many requests in a row — wait a minute and try again.',
  },
};

const TIMEOUT_RESULT: InlineAiError = {
  kind: 'transient',
  message: {
    ar: 'الطلب أخد وقت أطول من المتوقع — حاول تاني، مش هيتحسب عليك.',
    en: 'The request took too long — try again, you were not charged.',
  },
};

const BUSY_RESULT: InlineAiError = {
  kind: 'transient',
  message: {
    ar: 'الخدمة مشغولة دلوقتي — حاول تاني.',
    en: 'The service is busy right now — try again.',
  },
};

const GENERIC_RESULT: InlineAiError = {
  kind: 'generic',
  message: {
    ar: 'حصل خطأ، حاول مرة أخرى.',
    en: 'Something went wrong, try again.',
  },
};

/** Pull a string `code` off any error-ish value (AiClientError carries one). */
function errorCode(e: unknown): string {
  if (e && typeof e === 'object' && 'code' in e) {
    const c = (e as { code?: unknown }).code;
    if (typeof c === 'string') return c;
  }
  return '';
}

export function classifyInlineAiError(e: unknown): InlineAiError {
  // ── 1. Typed code from the AI client (preferred, stable) ──
  switch (errorCode(e)) {
    case 'quota_exceeded':
    case 'feature_locked':
      // Both route to the paywall-type result — the panel opens the upgrade
      // sheet on kind === 'quota'.
      return QUOTA_RESULT;
    case 'rate_limited':
      return RATE_LIMIT_RESULT;
    case 'timeout':
    case 'ai_timeout':
      return TIMEOUT_RESULT;
    case 'media_unsupported':
    case 'media_unsupported_by_fallback':
    case 'ai_failed':
      return BUSY_RESULT;
    case 'auth_required':
    case 'invalid_token':
      return {
        kind: 'generic',
        message: {
          ar: 'سجّل الدخول لاستخدام أدوات الذكاء الاصطناعي.',
          en: 'Sign in to use the AI tools.',
        },
      };
  }

  // ── 2. Legacy string sniffing (errors that bypassed the AI client) ──
  const raw = (e instanceof Error ? e.message : String(e ?? '')).toLowerCase();

  // Quota / entitlement: monthly limit reached, out of quota, 402/403.
  if (
    raw.includes('limit reached') ||
    raw.includes('quota') ||
    raw.includes('الحد') ||
    raw.includes('402') ||
    raw.includes('403')
  ) {
    return QUOTA_RESULT;
  }

  // Transient: rate-limited or server hiccup — retrying usually works.
  if (
    raw.includes('429') ||
    raw.includes('busy') ||
    raw.includes('rate') ||
    raw.includes('failed to fetch') ||
    raw.includes('network') ||
    raw.includes('timed out') ||
    raw.includes('timeout') ||
    /\b5\d\d\b/.test(raw)
  ) {
    return BUSY_RESULT;
  }

  return GENERIC_RESULT;
}
