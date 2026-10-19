/**
 * Per-process cache of what the brand AI reads (memory, catalog, offers). Its own tiny module so the knowledge
 * store can drop an entry after a save without importing the AI module (and the AI module imports the store).
 */
const TTL_MS = 5 * 60_000;
const entries = new Map<string, { at: number; value: unknown }>();
const versions = new Map<string, number>();

export function readBrandAiCache<T>(brandId: string): T | undefined {
  const hit = entries.get(brandId);
  return hit && Date.now() - hit.at < TTL_MS ? (hit.value as T) : undefined;
}
/** Taken when a load starts: a save that lands while the load is still reading makes its result too old to cache. */
export function brandAiCacheVersion(brandId: string): number { return versions.get(brandId) ?? 0; }
export function writeBrandAiCache(brandId: string, value: unknown, version = brandAiCacheVersion(brandId)) {
  if (version === brandAiCacheVersion(brandId)) entries.set(brandId, { at: Date.now(), value });
}
export function invalidateBrandAiContext(brandId: string) { entries.delete(brandId); versions.set(brandId, brandAiCacheVersion(brandId) + 1); }
