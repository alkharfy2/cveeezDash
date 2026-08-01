import type { ModeratorPresence, PresenceStatus } from './types/moderator-presence';

// Must stay ABOVE the client's HEARTBEAT_INTERVAL_MS (3min, use-presence-heartbeat.ts) with margin
// for one missed beat, else an actively-working moderator flickers to "offline" between beats.
// 6min = 3min interval + one skipped beat. Raising the beat interval without raising this is the
// bug to avoid.
// EXPORTED: this is the single source of truth. The same number used to be re-declared in
// moderator-alerts.ts and the presence-sweep cron, so raising it here alone would have left those
// two flipping working moderators to "offline" (and firing false coverage / late-login alerts)
// every time the 3-minute heartbeat had not landed in the last 90 seconds.
export const OFFLINE_THRESHOLD_MS = 6 * 60_000;
// NOTE: unreachable while AWAY_THRESHOLD_MS >= OFFLINE_THRESHOLD_MS — a doc that old already
// returned 'offline' above. Kept so the intent stays visible; 'away' is driven by tabVisible.
export const AWAY_THRESHOLD_MS = 5 * 60_000;

interface TimestampLike {
  toMillis?: () => number;
  seconds?: number;
  _seconds?: number;
}

function toMillis(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'number') return ts;
  const t = ts as TimestampLike;
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (typeof t.seconds === 'number') return t.seconds * 1000;
  if (typeof t._seconds === 'number') return t._seconds * 1000;
  return 0;
}

/**
 * Computes the live presence status from `lastHeartbeatAt`, regardless of the
 * `status` field stored on the doc. The stored status can be stale because no
 * cron flips it (Vercel Hobby restriction) — this helper is the source of
 * truth at read time.
 */
export function getLivePresenceStatus(doc: Partial<ModeratorPresence> | null | undefined, now: number = Date.now()): PresenceStatus {
  if (!doc?.lastHeartbeatAt) return 'offline';
  const last = toMillis(doc.lastHeartbeatAt);
  const age = now - last;
  if (age > OFFLINE_THRESHOLD_MS) return 'offline';
  if (!doc.tabVisible) return 'away';
  if (age > AWAY_THRESHOLD_MS) return 'away';
  return 'online';
}

export function getLastSeenMs(doc: Partial<ModeratorPresence> | null | undefined): number {
  return doc?.lastHeartbeatAt ? toMillis(doc.lastHeartbeatAt) : 0;
}

export function isLiveOnline(doc: Partial<ModeratorPresence> | null | undefined, now: number = Date.now()): boolean {
  return getLivePresenceStatus(doc, now) === 'online';
}
