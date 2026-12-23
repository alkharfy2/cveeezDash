import type { FunnelStage, FunnelState } from './types';

/** Fresh consent serves the new subject; the old erasure timestamp and purge still retire its files. */
export function erasureActive(state: Pick<FunnelState, 'erasureRequestedAtMs' | 'freshStartAtMs'> | null | undefined,
  purge?: { dueAtMs: number } | null): boolean {
  const fresh = state?.freshStartAtMs;
  return [state?.erasureRequestedAtMs, purge?.dueAtMs].some(at => at != null && !(fresh != null && fresh > at));
}

const ASKS_FIRST: ReadonlySet<string> = new Set<FunnelStage>(['routing', 'job_search', 'consent', 'refused', 'awaiting_cv', 'collecting', 'card', 'editing', 'paywall', 'confirming_control']);
/** Still on the way to the offer: «امسح بياناتي» is asked about once, because most of them had only copied the words from our own message
 * (campaign 2026-12-23). A subscriber, a stopped chat and a first message are erased at once. The gateway intake reads the same rule. */
export const asksBeforeErasing = (stage: string | undefined): boolean => stage !== undefined && ASKS_FIRST.has(stage);
