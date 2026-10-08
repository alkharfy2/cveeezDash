/**
 * PII Protection — detect and redact sensitive data from messages.
 * Prevents storing credit cards / national IDs in plain text.
 */

const CC_REGEX = /\b(?:\d[ -]?){13,19}\b/g;
const EGY_NATIONAL_ID_REGEX = /\b[2-3]\d{13}\b/g;
const CVV_AFTER_CARD_REGEX = /(?:\bcvv\b|\bcvc\b|\bرمز\s*أمان|\bالكود)\s*[:=]?\s*(\d{3,4})/gi;
const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

export interface PiiDetection {
  hasPii: boolean;
  types: string[];
  redactedMessage: string;
}

/**
 * Validates a credit card number using Luhn algorithm.
 */
function isValidCreditCard(num: string): boolean {
  const digits = num.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;

  let sum = 0;
  let alternate = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = parseInt(digits[i], 10);
    if (alternate) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alternate = !alternate;
  }
  return sum % 10 === 0;
}

export function detectAndRedactPii(message: string): PiiDetection {
  if (!message) return { hasPii: false, types: [], redactedMessage: message };

  const types: string[] = [];
  let redacted = message;

  // Credit card numbers (Luhn-validated to avoid false positives like phone numbers)
  redacted = redacted.replace(CC_REGEX, (match) => {
    if (isValidCreditCard(match)) {
      if (!types.includes('credit_card')) types.push('credit_card');
      return '[****-****-****-****]';
    }
    return match;
  });

  // Egyptian national ID (14 digits starting with 2 or 3)
  redacted = redacted.replace(EGY_NATIONAL_ID_REGEX, () => {
    if (!types.includes('national_id')) types.push('national_id');
    return '[XXX-NID-REDACTED-XXX]';
  });

  // CVV codes
  redacted = redacted.replace(CVV_AFTER_CARD_REGEX, (match, code) => {
    if (!types.includes('cvv')) types.push('cvv');
    return match.replace(code, '[CVV]');
  });

  // Emails are NOT redacted (we use them legitimately) but detected for awareness
  if (EMAIL_REGEX.test(message)) {
    if (!types.includes('email')) types.push('email');
  }

  return {
    hasPii: types.length > 0 && types.some((t) => t !== 'email'), // email alone isn't sensitive
    types,
    redactedMessage: redacted,
  };
}
