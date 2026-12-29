// Shared inbox list feed: ONE Firestore listener per channel (the newest 400 conversations, the
// exact query every desktop inbox used to run itself), fanned out to all open inboxes.
//
// Why: each inbox tab listened to 4 × 400 conversations on its own, so every conversation write
// (each message, receipt, AI tag…) was billed once per open tab, and every fresh load downloaded
// all 1,600 again. Here the server is billed once and tabs get the same documents from memory:
//   GET /api/inbox/feed    → full current list per channel (from memory)
//   GET /api/inbox/stream  → live changes after a version (Server-Sent Events)
// Visibility is unchanged: the same documents reach the same people; the page still applies
// ownership/brand filters exactly as it did on its own listener's results.
import { Timestamp, type DocumentData, type Firestore } from 'firebase-admin/firestore';
import { randomUUID } from 'node:crypto';

import { parseGatewaySessions } from '../sanad/gateway/config';

export const FEED_CHANNELS = {
  cveeez: 'whatsapp_conversations',
  promptmaster: 'sales_whatsapp_conversations',
  messenger: 'messenger_conversations',
  gateway: 'gateway_conversations',
  gateway_team: 'gateway_conversations',
} as const;
export type FeedChannel = keyof typeof FEED_CHANNELS;
export const isFeedChannel = (v: string): v is FeedChannel => Object.prototype.hasOwnProperty.call(FEED_CHANNELS, v);
/** Same window as the inbox page's LIST_LIMIT_DESKTOP. */
export const FEED_LIMIT = 400;
const LOG_BATCHES = 300;
const IDLE_MS = 10 * 60_000;
const STARTUP_TIMEOUT_MS = 20_000;

/** JSON-safe document: Timestamps become {__ts: millis} (the browser turns them back). */
export type EncodedDoc = Record<string, unknown>;
export type FeedChange = { type: 'added' | 'modified' | 'removed'; id: string; data?: EncodedDoc };
export interface FeedListener { onChanges(version: number, changes: FeedChange[]): void; onError(error: Error): void }

export function encodeValue(value: unknown): unknown {
  if (value instanceof Timestamp) return { __ts: value.toMillis() };
  if (value instanceof Date) return { __ts: value.getTime() };
  if (Array.isArray(value)) return value.map(encodeValue);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) out[key] = encodeValue(inner);
    return out;
  }
  return value;
}

export const feedMillis = (doc: EncodedDoc | undefined) => {
  const v = doc?.lastMessageAt as { __ts?: number } | undefined;
  return typeof v?.__ts === 'number' ? v.__ts : 0;
};

export class ChannelFeed {
  readonly epoch = randomUUID();
  private docs = new Map<string, EncodedDoc>();
  private version = 0;
  private log: { version: number; changes: FeedChange[] }[] = [];
  private listeners = new Set<FeedListener>();
  private unsubscribe: (() => void) | null = null;
  private ready: Promise<void> | null = null;
  private settle: { resolve(): void; reject(error: Error): void } | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  closed = false;

  constructor(private readonly db: () => Firestore, readonly collection: string, private readonly onClose: () => void, private readonly channel: string = collection) {}

  private start(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => { this.settle = { resolve, reject }; });
    this.ready.catch(() => { /* surfaced to each awaiting request */ });
    const timeout = setTimeout(() => this.close(new Error('inbox feed: initial snapshot timed out')), STARTUP_TIMEOUT_MS);
    timeout.unref?.();
    let first = true;
    try {
      let query = this.db().collection(this.collection).orderBy('lastMessageAt', 'desc');
      if (this.channel === 'gateway_team') {
        const sessions = [...parseGatewaySessions()];
        if (sessions.length) query = query.where('channelNumberId', 'not-in', sessions);
      }
      this.unsubscribe = query.limit(FEED_LIMIT)
        .onSnapshot((snapshot) => {
          if (this.closed) return;
          const changes: FeedChange[] = snapshot.docChanges().map((change) => {
            if (change.type === 'removed') {
              this.docs.delete(change.doc.id);
              return { type: 'removed' as const, id: change.doc.id };
            }
            const data = encodeValue(change.doc.data() as DocumentData) as EncodedDoc;
            this.docs.set(change.doc.id, data);
            return { type: change.type, id: change.doc.id, data };
          });
          if (first) {
            // The initial result is served by full(), never as a delta.
            first = false;
            clearTimeout(timeout);
            this.settle?.resolve();
            this.settle = null;
            return;
          }
          if (!changes.length) return;
          const version = ++this.version;
          this.log.push({ version, changes });
          if (this.log.length > LOG_BATCHES) this.log.shift();
          for (const listener of this.listeners) listener.onChanges(version, changes);
        }, (error) => this.close(error));
    } catch (error) {
      this.close(error instanceof Error ? error : new Error(String(error)));
    }
    return this.ready;
  }

  /** Stops the listener. With an error, every follower is told so it can reconnect or fall back. */
  close(error?: Error) {
    if (this.closed) return;
    this.closed = true;
    if (error) console.error('[inbox-feed] ' + this.channel + ' listener failed', error);
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const reason = error ?? new Error('inbox feed closed');
    this.settle?.reject(reason);
    this.settle = null;
    for (const listener of this.listeners) listener.onError(reason);
    this.listeners.clear();
    this.onClose(); // the next request builds a fresh feed (new epoch)
  }

  private touch() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (this.listeners.size || this.closed) return;
    this.idleTimer = setTimeout(() => { if (!this.listeners.size) this.close(); }, IDLE_MS);
    this.idleTimer.unref?.();
  }

  /** Current list, newest first. `sinceMs` keeps only conversations active from then on. */
  async full(sinceMs?: number): Promise<{ epoch: string; version: number; docs: { id: string; data: EncodedDoc }[] }> {
    await this.start();
    this.touch();
    const docs = [...this.docs].map(([id, data]) => ({ id, data }))
      .filter((d) => sinceMs == null || feedMillis(d.data) >= sinceMs)
      .sort((a, b) => feedMillis(b.data) - feedMillis(a.data));
    return { epoch: this.epoch, version: this.version, docs };
  }

  /**
   * Changes after `version`, then live ones through `listener`. Null when that version is gone
   * from the log or belongs to another epoch — the client then reloads the full list.
   */
  async follow(epoch: string, version: number, listener: FeedListener): Promise<{ changes: FeedChange[]; version: number; stop(): void } | null> {
    await this.start();
    if (this.closed || epoch !== this.epoch || version > this.version) return null;
    if (version < this.version && (this.log[0]?.version ?? Infinity) > version + 1) return null;
    // Synchronous from here on: no batch can land between the replay and the subscription.
    const changes = this.log.filter((batch) => batch.version > version).flatMap((batch) => batch.changes);
    this.listeners.add(listener);
    this.touch();
    return {
      changes, version: this.version,
      stop: () => { this.listeners.delete(listener); this.touch(); },
    };
  }
}

// One set of feeds per process, even if several route bundles load their own copy of this module.
const REGISTRY = Symbol.for('cveeez.inboxFeeds');
const holder = globalThis as unknown as Record<symbol, Map<string, ChannelFeed> | undefined>;
const feeds: Map<string, ChannelFeed> = holder[REGISTRY] ??= new Map();

export function inboxFeed(db: () => Firestore, channel: FeedChannel): ChannelFeed {
  let feed = feeds.get(channel);
  if (!feed || feed.closed) {
    const created: ChannelFeed = new ChannelFeed(db, FEED_CHANNELS[channel], () => {
      if (feeds.get(channel) === created) feeds.delete(channel);
    }, channel);
    feeds.set(channel, feed = created);
  }
  return feed;
}
