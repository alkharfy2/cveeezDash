// Browser-side TTL cache for small, rarely-changing GET payloads.
//
// Why: several inbox panels re-fetched channel-wide data inside an effect keyed on the OPEN
// CONVERSATION. Every conversation switch re-requested a payload identical to the one it already
// had — measured at ~460 requests per 30 minutes for quick-replies + starred-replies alone, each
// costing a serverless invocation and a Firestore read. The data is per-channel/per-brand, so the
// only thing the conversation id changed was how often it was fetched.
//
// The cache is module-level, so it also survives the panel unmounting and remounting.
interface Entry { at: number; value: unknown }

const cache = new Map<string, Entry>();
// Concurrent callers for the same key share ONE request instead of each firing their own.
const inflight = new Map<string, Promise<unknown>>();

/**
 * Returns a cached value if it is younger than `ttlMs`, otherwise runs `loader` and caches it.
 * A rejected loader is NOT cached — the next caller retries.
 */
export async function cachedGet<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;

  const pending = inflight.get(key);
  if (pending) return pending as Promise<T>;

  const p = loader()
    .then((value) => {
      cache.set(key, { at: Date.now(), value });
      return value;
    })
    .finally(() => {
      inflight.delete(key);
    });

  inflight.set(key, p as Promise<unknown>);
  return p;
}

/**
 * Drops cached entries whose key starts with `prefix`. Call after a mutation so the acting tab sees
 * its own change immediately rather than waiting out the TTL.
 */
export function invalidateCache(prefix: string): void {
  for (const key of Array.from(cache.keys())) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
}
