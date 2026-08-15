/**
 * Rate Limiter Middleware
 * Protects API endpoints from abuse by limiting requests per user/IP
 * 
 * Uses Firestore (via Admin SDK) as the primary store for distributed rate limiting.
 * Falls back to in-memory Map when Firestore is unavailable.
 * Works correctly on Vercel Serverless (unlike a pure in-memory approach).
 */

import { logger } from '@/lib/utils/logger';

interface RateLimitEntry {
  count: number;
  resetTime: number;
}

// In-memory fallback store (used when Firestore is unavailable)
const memoryStore = new Map<string, RateLimitEntry>();

// Cleanup old in-memory entries every 10 minutes
if (typeof setInterval !== 'undefined') {
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of memoryStore.entries()) {
      if (now > entry.resetTime) {
        memoryStore.delete(key);
      }
    }
  }, 10 * 60 * 1000);
}

export interface RateLimitConfig {
  /**
   * Maximum number of requests allowed in the time window
   */
  maxRequests: number;

  /**
   * Time window in milliseconds
   */
  windowMs: number;

  /**
   * Identifier type: 'userId' or 'ip' or 'combined'
   */
  identifierType?: 'userId' | 'ip' | 'combined';

  /**
   * Custom error message
   */
  message?: string;
}

/**
 * Default rate limit configurations for different endpoints
 */
export const RateLimitPresets = {
  // Strict: For expensive operations like payments
  STRICT: {
    maxRequests: 20,
    windowMs: 10 * 60 * 1000, // 10 minutes
    identifierType: 'userId' as const,
    message: 'Too many requests. Please wait before trying again.',
  },

  // AI Generation: For AI CV builder endpoints
  AI_GENERATION: {
    maxRequests: 15,
    windowMs: 5 * 60 * 1000, // 5 minutes
    identifierType: 'userId' as const,
    message: 'Too many AI generation requests. Please wait before trying again.',
  },

  // AI Edit: For AI edit and extract endpoints (higher rate)
  AI_EDIT: {
    maxRequests: 30,
    windowMs: 5 * 60 * 1000, // 5 minutes
    identifierType: 'userId' as const,
    message: 'Too many AI requests. Please slow down.',
  },

  // Moderate: For standard API operations
  MODERATE: {
    maxRequests: 30,
    windowMs: 60 * 1000, // 1 minute
    identifierType: 'combined' as const,
    message: 'Too many requests. Please slow down.',
  },

  // Lenient: For read-only operations
  LENIENT: {
    maxRequests: 100,
    windowMs: 60 * 1000, // 1 minute
    identifierType: 'ip' as const,
    message: 'Too many requests. Please try again later.',
  },
};

/**
 * Check rate limit for a user/IP
 * Uses Firestore transaction for atomic read/increment.
 * Falls back to in-memory store if Firestore fails.
 */
export async function checkRateLimit(
  identifier: string,
  config: RateLimitConfig
): Promise<{
  allowed: boolean;
  remaining: number;
  resetTime: number;
  message?: string;
}> {
  try {
    return await checkRateLimitFirestore(identifier, config);
  } catch (error) {
    logger.warn('[RateLimiter] Firestore unavailable, using in-memory fallback:', error);
    return checkRateLimitMemory(identifier, config);
  }
}

/**
 * Firestore-based rate limiting using admin SDK transaction
 */
async function checkRateLimitFirestore(
  identifier: string,
  config: RateLimitConfig
): Promise<{
  allowed: boolean;
  remaining: number;
  resetTime: number;
  message?: string;
}> {
  // Dynamic import to avoid loading admin SDK at module level
  const { adminDb } = await import('@/firebase/admin-config');
  const now = Date.now();

  // Use a deterministic doc ID from the identifier
  const docId = identifier.replace(/[/\\#.*[\]]/g, '_');
  const docRef = adminDb.collection('rateLimits').doc(docId);

  const result = await adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(docRef);
    const data = snap.data() as { count?: number; resetTime?: number; expiresAt?: FirebaseFirestore.Timestamp } | undefined;

    // Check if entry exists and hasn't expired
    if (data && data.resetTime && now < data.resetTime) {
      const currentCount = data.count || 0;

      if (currentCount >= config.maxRequests) {
        return {
          allowed: false,
          remaining: 0,
          resetTime: data.resetTime,
          message: config.message || 'Rate limit exceeded',
        };
      }

      // Increment
      tx.update(docRef, { count: currentCount + 1 });
      return {
        allowed: true,
        remaining: config.maxRequests - currentCount - 1,
        resetTime: data.resetTime,
      };
    }

    // Create or reset entry
    const resetTime = now + config.windowMs;
    const expiresAt = new Date(resetTime + 60_000); // TTL: window + 1 min buffer

    tx.set(docRef, {
      count: 1,
      resetTime,
      identifier,
      expiresAt,
      updatedAt: new Date(),
    });

    return {
      allowed: true,
      remaining: config.maxRequests - 1,
      resetTime,
    };
  });

  return result;
}

/**
 * In-memory fallback rate limiting (same logic as before)
 */
function checkRateLimitMemory(
  identifier: string,
  config: RateLimitConfig
): {
  allowed: boolean;
  remaining: number;
  resetTime: number;
  message?: string;
} {
  const now = Date.now();
  const entry = memoryStore.get(identifier);

  if (!entry || now > entry.resetTime) {
    memoryStore.set(identifier, { count: 1, resetTime: now + config.windowMs });
    return { allowed: true, remaining: config.maxRequests - 1, resetTime: now + config.windowMs };
  }

  if (entry.count >= config.maxRequests) {
    return { allowed: false, remaining: 0, resetTime: entry.resetTime, message: config.message || 'Rate limit exceeded' };
  }

  entry.count++;
  memoryStore.set(identifier, entry);
  return { allowed: true, remaining: config.maxRequests - entry.count, resetTime: entry.resetTime };
}

/**
 * Get identifier for rate limiting based on config
 */
export function getRateLimitIdentifier(
  userId: string | null,
  ip: string | null,
  type: 'userId' | 'ip' | 'combined' = 'combined'
): string {
  switch (type) {
    case 'userId':
      return userId ? `user:${userId}` : `ip:${ip || 'unknown'}`;
    case 'ip':
      return `ip:${ip || 'unknown'}`;
    case 'combined':
      // True composite: an authenticated abuser is ALSO bounded per-IP, so a
      // single account cannot fan out across many IPs (and vice-versa) to
      // bypass the limit. Anonymous callers fall back to an IP-only key.
      return userId
        ? `user:${userId}|ip:${ip || 'unknown'}`
        : `ip:${ip || 'unknown'}`;
    default:
      return `ip:${ip || 'unknown'}`;
  }
}

/**
 * Get the TRUSTED client IP from request headers.
 *
 * SECURITY: the leftmost `x-forwarded-for` hop is client-controlled and
 * therefore spoofable behind Vercel — using it as the rate-limit key lets an
 * attacker mint unlimited distinct identities by rotating the header. We must
 * only trust headers added by the infrastructure closest to us:
 *   1. `x-vercel-forwarded-for` — set by Vercel to the REAL client IP; cannot
 *      be spoofed by the client.
 *   2. `x-real-ip` — set by the trusted reverse proxy.
 *   3. The RIGHTMOST `x-forwarded-for` hop — appended by the proxy nearest to
 *      us (still safer than the leftmost, attacker-controlled, hop).
 *   4. `cf-connecting-ip` — Cloudflare fallback (only meaningful when fronted
 *      by Cloudflare; harmless elsewhere).
 * Mirrors getTrustedClientIp() in app/api/portfolio/track-view/route.ts.
 *
 * The return value is used by callers only as an opaque rate-limit key / log /
 * hash, so this is behavior-compatible with the previous signature.
 */
export function getClientIp(headers: Headers): string | null {
  // 1. Vercel's unspoofable real-client IP (preferred behind Vercel).
  const vercel = headers.get('x-vercel-forwarded-for');
  if (vercel) {
    return vercel.split(',')[0].trim();
  }

  // 2. Real IP set by a trusted reverse proxy.
  const realIp = headers.get('x-real-ip');
  if (realIp) {
    return realIp.trim();
  }

  // 3. Rightmost x-forwarded-for hop (added by the trusted proxy closest to
  //    us) — NEVER the leftmost, which is attacker-controlled.
  const forwardedFor = headers.get('x-forwarded-for');
  if (forwardedFor) {
    const hops = forwardedFor.split(',').map((h) => h.trim()).filter(Boolean);
    if (hops.length) {
      return hops[hops.length - 1];
    }
  }

  // 4. Cloudflare fallback.
  const cfConnectingIp = headers.get('cf-connecting-ip');
  if (cfConnectingIp) {
    return cfConnectingIp.trim();
  }

  // Terminal fallback.
  return null;
}

/**
 * Format time remaining for user-friendly messages
 */
export function formatTimeRemaining(resetTime: number): string {
  const now = Date.now();
  const diff = resetTime - now;

  if (diff <= 0) return '0 seconds';

  const seconds = Math.floor(diff / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);

  if (hours > 0) {
    return `${hours} hour${hours > 1 ? 's' : ''}`;
  }
  if (minutes > 0) {
    return `${minutes} minute${minutes > 1 ? 's' : ''}`;
  }
  return `${seconds} second${seconds > 1 ? 's' : ''}`;
}
