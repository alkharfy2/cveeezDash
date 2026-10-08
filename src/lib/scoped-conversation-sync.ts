// Shared wire format for the designer's bounded, incremental conversation view.
export interface ScopedMessage {
  id: string;
  direction: 'inbound' | 'outbound';
  type: string;
  text: string;
  mediaUrl?: string;
  timestamp: number;
  timestampSeconds?: number;
  timestampNanoseconds?: number;
  status?: string;
  sentByName?: string;
}

export interface MessageCursor {
  seconds: number;
  nanoseconds: number;
  resetAt: number;
}

export const SCOPED_MESSAGE_LIMIT = 100;
// Periodically reconcile legacy writers, backfills and deletions as well as deltas.
export const SCOPED_RECONCILE_MS = 5 * 60_000;

export function encodeMessageCursor(cursor: MessageCursor): string {
  return `${cursor.seconds}:${cursor.nanoseconds}:${cursor.resetAt}`;
}

export function parseMessageCursor(value: string | null): MessageCursor | null {
  if (!value || !/^\d+:\d+:\d+$/.test(value)) return null;
  const [seconds, nanoseconds, resetAt] = value.split(':').map(Number);
  if (!Number.isSafeInteger(seconds) || seconds <= 0 ||
      !Number.isSafeInteger(nanoseconds) || nanoseconds < 0 || nanoseconds >= 1e9 ||
      !Number.isSafeInteger(resetAt) || resetAt <= 0) return null;
  return { seconds, nanoseconds, resetAt };
}

export function needsMessageReset(cursor: MessageCursor | null, now: number): boolean {
  return !cursor || cursor.resetAt > now || cursor.seconds * 1000 > now + 60_000 ||
    now - cursor.resetAt >= SCOPED_RECONCILE_MS;
}

export function mergeScopedMessages(previous: ScopedMessage[], changes: ScopedMessage[], reset: boolean): ScopedMessage[] {
  const byId = new Map((reset ? [] : previous).map((message) => [message.id, message]));
  for (const message of changes) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => {
    const seconds = (a.timestampSeconds ?? Math.floor(a.timestamp / 1000)) -
      (b.timestampSeconds ?? Math.floor(b.timestamp / 1000));
    const nanos = (a.timestampNanoseconds ?? (a.timestamp % 1000) * 1e6) -
      (b.timestampNanoseconds ?? (b.timestamp % 1000) * 1e6);
    return seconds || nanos || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }).slice(-SCOPED_MESSAGE_LIMIT);
}
