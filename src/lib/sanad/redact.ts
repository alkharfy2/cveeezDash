const SECRET_NAME = /(KEY|SECRET|TOKEN|PASSWORD|PRIVATE|CREDENTIAL|HMAC|SIGNING)/i;
const SECRET_FIELD = /(pass(word|wd)?$|secret|token|api[-_]?key|authorization|cookie|private[-_]?key|credential|signature|^code$)/i;
const MAX_LENGTH = 500;

/** Only fixed error names and bounded status/service codes belong in builder diagnostics. */
export function safeErrorDetail(error: unknown): { errorClass: string; errorCode?: string | number } {
  try {
    if (!error || typeof error !== 'object') return { errorClass: 'unknown' };
    const { name, code, status } = error as { name?: unknown; code?: unknown; status?: unknown };
    const errorClass = typeof name === 'string' && ['Error', 'TypeError', 'RangeError', 'SyntaxError',
      'FirebaseError', 'GoogleError', 'SanadBudgetDenied', 'SanadProviderHttpError', 'SanadProviderParseError'].includes(name)
      ? name : 'unknown';
    const serviceCodes = ['cancelled', 'unknown', 'invalid-argument', 'deadline-exceeded', 'not-found',
      'already-exists', 'permission-denied', 'resource-exhausted', 'failed-precondition', 'aborted',
      'out-of-range', 'unimplemented', 'internal', 'unavailable', 'data-loss', 'unauthenticated',
      'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOENT'];
    const numericCode = (value: unknown): value is number => typeof value === 'number'
      && Number.isInteger(value) && ((value >= 0 && value <= 16) || (value >= 100 && value <= 599));
    const errorCode = numericCode(code) || (typeof code === 'string' && serviceCodes.includes(code)) ? code
      : numericCode(status) ? status : undefined;
    return { errorClass, ...(errorCode !== undefined ? { errorCode } : {}) };
  } catch { return { errorClass: 'unknown' }; }
}

function stringify(input: unknown, scrub: (value: string) => string): string {
  if (input instanceof Error) return scrub(`${input.name}: ${input.message}`);
  if (typeof input === 'string') return scrub(input);
  const seen = new WeakSet<object>();
  return JSON.stringify(input, (key, value: unknown) => {
    if (SECRET_FIELD.test(key)) return '[secret]';
    if (value instanceof Error) return scrub(`${value.name}: ${value.message}`);
    if (typeof value === 'string') return scrub(value);
    if (typeof value === 'bigint' || typeof value === 'symbol') return scrub(String(value));
    if (value !== null && typeof value === 'object') {
      if (seen.has(value)) return '[circular]';
      seen.add(value);
    }
    return value;
  }) ?? scrub(String(input));
}

/** Scrub before truncating so a length limit cannot expose part of a credential. */
export function redactForLog(input: unknown): string {
  try {
    const secrets = Object.entries(process.env)
      .filter(([name, value]) => SECRET_NAME.test(name) && value !== undefined && value.length >= 8)
      .flatMap(([, value]) => [value!, JSON.stringify(value!).slice(1, -1)])
      .sort((a, b) => b.length - a.length);
    const scrub = (value: string): string => {
      let text = value;
      for (const secret of secrets) text = text.split(secret).join('[secret]');

      text = text
        .replace(/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g, '[secret]')
        .replace(/\s/gu, ' ')
        .replace(/\/api\/sanad\/files\/[^\s"'`?#]+/g, '/api/sanad/files/[token]')
        .replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{40,}(?![A-Za-z0-9_-])/g, '[secret]')
        .replace(/\bsk-ant-[0-9A-Za-z_-]+/g, '[secret]')
        .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '[secret]')
        .replace(/\bgsk_[0-9A-Za-z]{10,}/g, '[secret]')
        .replace(/\b(Bearer\s+)[^\s"'`,;<>]+/gi, '$1[secret]')
        .replace(/\b(x-(?:goog-)?api-key\s*:\s*)[^\s"'`,;<>]+/gi, '$1[secret]')
        .replace(/\beyJ[0-9A-Za-z_-]*\.[0-9A-Za-z_-]+\.[0-9A-Za-z_-]+/g, '[secret]')
        .replace(/([?&](?:key|token|signature|sig|access_token|X-Amz-Signature|X-Amz-Credential)=)[^&#\s"'<>]*/gi, '$1[secret]');

      text = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`]+/gi, (raw) => {
        const suffix = /[?#]/.test(raw) ? '?[redacted]' : '';
        // Drop URL userinfo too: only the scheme, host and path belong in logs.
        const base = raw.split(/[?#]/, 1)[0].replace(/(:\/\/)[^/]*@/, '$1');
        return base + suffix;
      });
      text = text
        .replace(/\?[A-Za-z0-9_.%~-]+=[^\s<>"'`#]*/g, '?[redacted]')
        .replace(/(^|[\s("'`=:,;])(\/[^\s<>"'`?]*)\?[^\s<>"'`]*/g, '$1$2?[redacted]')
        .replace(/(["']?)([A-Za-z_][A-Za-z0-9_-]*)\1(\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;&<>"'`]+)/g,
          (match, quote: string, name: string, separator: string, value: string) => {
            if (!SECRET_FIELD.test(name)) return match;
            const valueQuote = /^["']/.test(value) ? value[0] : '';
            return `${quote}${name}${quote}${separator}${valueQuote}[secret]${valueQuote}`;
          })
        // Percent-encoded @ still identifies a mailbox.
        .replace(/%40/gi, '@')
        .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) - (digit <= '٩' ? 0x660 : 0x6f0)))
        .replace(/[0-9]+(?:-[0-9]+)*(?::[0-9]+)?@(?:c\.us|lid|s\.whatsapp\.net|g\.us)\b/gi, '[wa-id]')
        .replace(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,}\b/gi, '[email]');

      // Match dates and times first so their separators never turn them into phone numbers.
      text = text.split(/(\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?\b|\b\d{2}:\d{2}(?::\d{2})?\b|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b)/g)
        .map((part, index) => index % 2 ? part : part
          .replace(/(?<![\d+\-])(?:\+20|0020)(?:[ /.()\[\]-]*\d){7,12}(?![ /.()\[\]-]*\d)/g, '[phone]')
          .replace(/(?<!\d)\d{14}(?!\d)/g, '[national-id]')
          .replace(/(?<=-)\d(?:[ /.()\[\]-]*\d){9,14}(?![ /.()\[\]-]*\d)/g, '[phone]')
          .replace(/(?<![\d+\-])\+?\d(?:[ /.()\[\]-]*\d){7,14}(?![ /.()\[\]-]*\d)/g, '[phone]'))
        .join('');
      return text;
    };
    return scrub(stringify(input, scrub)).slice(0, MAX_LENGTH);
  } catch {
    // Untrusted errors may contain throwing getters, proxies or serialization hooks.
    return '[unserializable]';
  }
}

function output(level: 'log' | 'warn' | 'error', tag: string, message: string, detail: unknown, hasDetail: boolean): void {
  const line = `[sanad:${redactForLog(tag)}] ${redactForLog(message)}`;
  console[level](line + (hasDetail ? ` — ${redactForLog(detail)}` : ''));
}

export const sanadLog = {
  info(tag: string, message: string, detail?: unknown): void {
    output('log', tag, message, detail, arguments.length >= 3);
  },
  warn(tag: string, message: string, detail?: unknown): void {
    output('warn', tag, message, detail, arguments.length >= 3);
  },
  error(tag: string, message: string, detail?: unknown): void {
    output('error', tag, message, detail, arguments.length >= 3);
  },
};
