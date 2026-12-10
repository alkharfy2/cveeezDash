import type { FunnelState } from './types';

/** Fresh consent serves the new subject; the old erasure timestamp and purge still retire its files. */
export function erasureActive(state: Pick<FunnelState, 'erasureRequestedAtMs' | 'freshStartAtMs'> | null | undefined,
  purge?: { dueAtMs: number } | null): boolean {
  const fresh = state?.freshStartAtMs;
  return [state?.erasureRequestedAtMs, purge?.dueAtMs].some(at => at != null && !(fresh != null && fresh > at));
}
