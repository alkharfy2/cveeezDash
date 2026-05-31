// Phone-number normalization — single source of truth (per CLAUDE.md: never
// duplicate helpers in src/lib). Extracted from the admin create-user route so
// the webhook + task-alert paths can match an inbound sender to a stored user.

/**
 * Normalize a raw phone string to E.164 (e.g. "+201234567890").
 * - Accepts a leading "+", an international "00" prefix, or a local Egyptian
 *   "0xxxxxxxxx" form (→ "+20xxxxxxxxx").
 * - Throws `Error('invalid-phone-number')` when the digit count is out of range.
 * - Returns `undefined` for empty input.
 */
export function normalizePhoneNumberToE164(raw?: string): string | undefined {
  if (!raw) return undefined;

  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  // Keep only digits and a single leading plus sign if present.
  const hasPlusPrefix = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return undefined;

  let normalizedDigits = digits;

  // Handle international prefix like 0020xxxxxxxxxx.
  if (normalizedDigits.startsWith('00')) {
    normalizedDigits = normalizedDigits.slice(2);
  } else if (!hasPlusPrefix) {
    // Default local Egyptian mobile format: 01xxxxxxxxx -> +20xxxxxxxxxx.
    if (normalizedDigits.startsWith('0')) {
      normalizedDigits = `20${normalizedDigits.slice(1)}`;
    }
  }

  // E.164 allows up to 15 digits after + and at least 8 for practical validity.
  if (normalizedDigits.length < 8 || normalizedDigits.length > 15) {
    throw new Error('invalid-phone-number');
  }

  return `+${normalizedDigits}`;
}

/** Like `normalizePhoneNumberToE164` but never throws — returns `undefined` on bad input. */
export function safeNormalizePhone(raw?: string): string | undefined {
  try {
    return normalizePhoneNumberToE164(raw);
  } catch {
    return undefined;
  }
}

/** True when two phone strings refer to the same number after E.164 normalization. */
export function samePhoneNumber(a?: string, b?: string): boolean {
  const na = safeNormalizePhone(a);
  const nb = safeNormalizePhone(b);
  return !!na && na === nb;
}
