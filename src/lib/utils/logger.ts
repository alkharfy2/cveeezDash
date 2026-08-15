/**
 * Logger utility for production-safe logging
 * Automatically disables logs in production builds
 * S7: Supports remote error reporting via NEXT_PUBLIC_LOG_ENDPOINT or LOG_ENDPOINT
 */

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

interface LoggerConfig {
  enableInProduction?: boolean;
  minLevel?: LogLevel;
  /** URL to POST error/warn logs to (Vercel LogTail, Sentry, custom endpoint) */
  remoteEndpoint?: string;
}

const logLevels: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

class Logger {
  private config: LoggerConfig;
  private isProduction: boolean;
  private remoteEndpoint: string | null;

  constructor(config: LoggerConfig = {}) {
    this.config = {
      enableInProduction: false,
      minLevel: 'debug',
      ...config,
    };
    this.isProduction = process.env.NODE_ENV === 'production';
    // S7: Resolve remote endpoint from config or env
    this.remoteEndpoint =
      config.remoteEndpoint ||
      (typeof process !== 'undefined'
        ? process.env.NEXT_PUBLIC_LOG_ENDPOINT || process.env.LOG_ENDPOINT || null
        : null);
  }

  private shouldLog(level: LogLevel): boolean {
    // Always allow errors
    if (level === 'error') {
      return true;
    }

    // QW6: Always allow warnings in production (visible in Vercel logs)
    if (level === 'warn') {
      return true;
    }

    // Check if logging is enabled in production
    if (this.isProduction && !this.config.enableInProduction) {
      return false;
    }

    // Check log level
    const currentLevel = logLevels[level];
    const minLevel = logLevels[this.config.minLevel || 'debug'];

    return currentLevel >= minLevel;
  }

  /**
   * Sanitize PII from log arguments in production.
   * Replaces emails → [EMAIL] and phone numbers → [PHONE].
   */
  private sanitizeArgs(args: unknown[]): unknown[] {
    if (!this.isProduction) return args;
    return args.map((a) => {
      if (typeof a === 'string') {
        return a
          .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[EMAIL]')
          .replace(/(\+?\d[\d\s-]{8,})/g, '[PHONE]');
      }
      return a;
    });
  }

  debug(...args: unknown[]): void {
    if (this.shouldLog('debug')) {
      console.log('[DEBUG]', ...this.sanitizeArgs(args));
    }
  }

  info(...args: unknown[]): void {
    if (this.shouldLog('info')) {
      console.info('[INFO]', ...this.sanitizeArgs(args));
    }
  }

  warn(...args: unknown[]): void {
    if (this.shouldLog('warn')) {
      console.warn('[WARN]', ...this.sanitizeArgs(args));
      this.sendRemote('warn', args);
    }
  }

  error(...args: unknown[]): void {
    if (this.shouldLog('error')) {
      console.error('[ERROR]', ...this.sanitizeArgs(args));
      this.sendRemote('error', args);
    }
  }

  /**
   * S7: Send log entry to remote endpoint (fire-and-forget)
   * Only sends warn/error in production to avoid noise
   */
  private sendRemote(level: 'warn' | 'error', args: unknown[]): void {
    if (!this.isProduction || !this.remoteEndpoint) return;

    try {
      const message = args
        .map((a) => {
          if (a instanceof Error) return `${a.name}: ${a.message}`;
          if (typeof a === 'object') {
            try { return JSON.stringify(a); } catch { return String(a); }
          }
          return String(a);
        })
        .join(' ');

      // Sanitize PII: strip emails and phone numbers
      const sanitized = message
        .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[EMAIL]')
        .replace(/(\+?\d[\d\s-]{8,})/g, '[PHONE]');

      // Fire-and-forget POST — do NOT await to avoid blocking
      fetch(this.remoteEndpoint!, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          level,
          message: sanitized,
          timestamp: new Date().toISOString(),
          source: 'cveeez-logger',
        }),
      }).catch(() => {
        // Silently ignore network failures for remote logging
      });
    } catch {
      // Never let remote logging break the app
    }
  }

  /**
   * Log with a custom prefix
   */
  log(prefix: string, ...args: unknown[]): void {
    if (this.shouldLog('info')) {
      console.log(`[${prefix}]`, ...args);
    }
  }

  /**
   * Group logs together (development only)
   */
  group(label: string): void {
    if (!this.isProduction) {
      console.group(label);
    }
  }

  groupEnd(): void {
    if (!this.isProduction) {
      console.groupEnd();
    }
  }

  /**
   * Time a function execution (development only)
   */
  time(label: string): void {
    if (!this.isProduction) {
      console.time(label);
    }
  }

  timeEnd(label: string): void {
    if (!this.isProduction) {
      console.timeEnd(label);
    }
  }
}

// Create default logger instance
export const logger = new Logger();

// Export Logger class for custom instances
export { Logger };
