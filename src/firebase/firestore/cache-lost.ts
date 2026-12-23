const RELOADED_AT_KEY = 'cveeez_cache_lost_reload_at';
const RELOAD_COOLDOWN_MS = 5 * 60_000;

/**
 * True when the browser deleted Firestore's IndexedDB cache under an open tab (full disk, «clear site
 * data»). The SDK then refuses to reopen it, so every new listener fails until the page is reloaded.
 * A lost connection never looks like this: it is served from the cache, not sent to the error callback.
 */
export function isFirestoreCacheLost(error: { code?: string; message?: string } | null | undefined): boolean {
  return error?.code === 'unavailable' && /indexeddb/i.test(error.message ?? '');
}

/** Reload the page, at most once per 5 minutes per tab so a broken browser never loops. */
export function reloadForLostCache(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOADED_AT_KEY)) || 0;
    if (Date.now() - last < RELOAD_COOLDOWN_MS) return false;
    sessionStorage.setItem(RELOADED_AT_KEY, String(Date.now()));
  } catch {
    return false; // cannot remember the reload → do not risk a loop
  }
  window.location.reload();
  return true;
}
