'use client';
// Browser side of the shared inbox feed (server: src/lib/server/inbox-feed.ts).
//
// The inbox used to run its own Firestore listener on the newest 400 conversations of each
// channel, so every conversation write was billed once per open tab. Now the server listens
// once; this module loads the list from /api/inbox/feed and keeps it live over one
// Server-Sent-Events stream per tab (/api/inbox/stream), resuming from the last version it saw.
// It hands the page snapshot-shaped objects, so the page's existing handlers (applySnapshot,
// deep links, selected-conversation refresh) work unchanged.
//
// Safety net: if the feed is switched off (INBOX_FEED=off) or keeps failing, each main channel
// goes back to its direct Firestore listener — the inbox never goes blank because of the feed.
import { onSnapshot, Timestamp, type Query, type QuerySnapshot } from 'firebase/firestore';
import { apiFetch } from '@/lib/api-client';

export type FeedChannel = 'cveeez' | 'promptmaster' | 'messenger' | 'gateway' | 'gateway_team';
type Doc = Record<string, unknown>;
type Change = { type: 'added' | 'modified' | 'removed'; doc: { id: string; data(): Doc } };
type WireChange = { type: string; id: string; data?: Doc };

/** What a subscriber shows: compact clients keep conversations active since `sinceMs`, capped. */
export interface FeedView { limit: number; sinceMs?: number }

/** The part of a QuerySnapshot the inbox handlers use. */
export interface ConversationSnapshot {
  docChanges(): Array<{ type: string; doc: { id: string; data(): unknown } }>;
  metadata: { fromCache: boolean; hasPendingWrites: boolean };
}

interface Subscriber { view: FeedView; shown: Map<string, Doc>; next(s: ConversationSnapshot): void; fail(): void }
interface ChannelState {
  epoch: string | null;
  version: number;
  docs: Map<string, Doc>;
  /** JSON each doc was decoded from: a reload keeps unchanged rows identical (rows memoise on identity). */
  raw: Map<string, string>;
  /** Window of the last full load (undefined = the whole server window). */
  loadedSince: number | undefined;
  subscribers: Set<Subscriber>;
  loading: Promise<void> | null;
  failures: number;
}

const RETAIN_MS = 10 * 60_000;   // keep a loaded list this long after the inbox closes
const DISABLE_MS = 10 * 60_000;  // after repeated failures, use direct listeners for a while
const MAX_FAILURES = 5;
const channels = new Map<FeedChannel, ChannelState>();
let disabledUntil = 0;
let stream: AbortController | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let retainTimer: ReturnType<typeof setTimeout> | null = null;
let streamFailures = 0;

function decode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decode);
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === '__ts') return Timestamp.fromMillis((value as { __ts: number }).__ts);
    const out: Doc = {};
    for (const key of keys) out[key] = decode((value as Doc)[key]);
    return out;
  }
  return value;
}

const millis = (doc: Doc) => (doc.lastMessageAt as Timestamp | undefined)?.toMillis?.() ?? 0;
const removal = (id: string): Change => ({ type: 'removed', doc: { id, data: () => ({}) } });
const snapshot = (changes: Change[]): ConversationSnapshot => ({
  docChanges: () => changes,
  // Served by the server feed, not a browser Firestore read (the read meter skips cache snapshots).
  metadata: { fromCache: true, hasPendingWrites: false },
});

function state(channel: FeedChannel): ChannelState {
  let found = channels.get(channel);
  if (!found) {
    found = { epoch: null, version: 0, docs: new Map(), raw: new Map(), loadedSince: undefined, subscribers: new Set(), loading: null, failures: 0 };
    channels.set(channel, found);
  }
  return found;
}

/** Sends a subscriber the difference between what it shows and what its view selects now. */
function emit(channelState: ChannelState, sub: Subscriber, initial = false) {
  let selected = [...channelState.docs];
  if (sub.view.sinceMs != null) selected = selected.filter(([, doc]) => millis(doc) >= sub.view.sinceMs!);
  if (selected.length > sub.view.limit) selected = selected.sort((a, b) => millis(b[1]) - millis(a[1])).slice(0, sub.view.limit);
  const next = new Map(selected);
  const changes: Change[] = [];
  for (const id of sub.shown.keys()) if (!next.has(id)) changes.push(removal(id));
  for (const [id, doc] of next) {
    const before = sub.shown.get(id);
    if (before !== doc) changes.push({ type: before ? 'modified' : 'added', doc: { id, data: () => doc } });
  }
  sub.shown = next;
  if (changes.length || initial) sub.next(snapshot(changes));
}

/** Gives up on the feed for a while: every subscriber returns to its direct listener. */
function disable() {
  disabledUntil = Date.now() + DISABLE_MS;
  stopStream();
  const subs = [...channels.values()].flatMap((s) => [...s.subscribers]);
  channels.clear();
  failSubscribers(subs);
}

function failSubscribers(subs: Subscriber[]) {
  for (const sub of subs) {
    // Clear what the feed showed first, so the direct listener starts from an empty list.
    if (sub.shown.size) sub.next(snapshot([...sub.shown.keys()].map(removal)));
    sub.shown = new Map();
    sub.fail();
  }
}

function dropTeamFeed() {
  const team = channels.get('gateway_team');
  if (!team) return;
  channels.delete('gateway_team');
  const subs = [...team.subscribers];
  team.subscribers.clear();
  failSubscribers(subs);
  if (team.epoch) restartStream();
}

const isPermanent = (error: unknown) => (error as { permanent?: boolean }).permanent === true;

async function loadFull(channel: FeedChannel): Promise<void> {
  const channelState = state(channel);
  if (channelState.loading) return channelState.loading;
  // Compact subscribers only need today + yesterday; anything wider needs the whole window.
  const windows = [...channelState.subscribers].map((s) => s.view.sinceMs);
  const sinceMs = windows.length && windows.every((w) => w != null) ? Math.min(...(windows as number[])) : undefined;
  channelState.loading = (async () => {
    const response = await apiFetch('/api/inbox/feed?channels=' + channel + (sinceMs != null ? '&since=' + Math.floor(sinceMs) : ''), { cache: 'no-store' });
    const body = await response.json().catch(() => null) as { feeds?: Record<string, { epoch?: string; version?: number; docs?: { id: string; data: Doc }[] }> } | null;
    const feed = body?.feeds?.[channel];
    if (!response.ok || !feed?.epoch || !feed.docs) {
      throw Object.assign(new Error('inbox feed unavailable'), { permanent: [401, 403, 503].includes(response.status) });
    }
    if (channels.get(channel) !== channelState) return; // disabled meanwhile
    const docs = new Map<string, Doc>();
    const raw = new Map<string, string>();
    for (const { id, data } of feed.docs) {
      const json = JSON.stringify(data);
      const kept = channelState.raw.get(id) === json ? channelState.docs.get(id) : undefined;
      docs.set(id, kept ?? decode(data) as Doc);
      raw.set(id, json);
    }
    Object.assign(channelState, { docs, raw, epoch: feed.epoch, version: feed.version ?? 0, loadedSince: sinceMs, failures: 0 });
    for (const sub of channelState.subscribers) emit(channelState, sub, true);
  })().finally(() => { channelState.loading = null; });
  return channelState.loading;
}

function applyChanges(channel: FeedChannel, version: number, changes: WireChange[]) {
  const channelState = channels.get(channel);
  if (!channelState || version <= channelState.version) return;
  for (const change of changes) {
    if (change.type === 'removed' || !change.data) {
      channelState.docs.delete(change.id);
      channelState.raw.delete(change.id);
    } else {
      channelState.docs.set(change.id, decode(change.data) as Doc);
      channelState.raw.set(change.id, JSON.stringify(change.data));
    }
  }
  channelState.version = version;
  for (const sub of channelState.subscribers) emit(channelState, sub);
}

function stopStream() {
  stream?.abort();
  stream = null;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
}

/** (Re)opens the one stream for all loaded channels; collapses bursts (4 channels loading at once). */
function restartStream(delayMs = 100) {
  stopStream();
  reconnectTimer = setTimeout(() => { reconnectTimer = null; void connect(); }, delayMs);
}

async function reloadChannel(channel: FeedChannel) {
  const channelState = channels.get(channel);
  if (!channelState?.subscribers.size) return;
  try {
    await loadFull(channel);
  } catch (error) {
    if (channels.get(channel) !== channelState || !channelState.subscribers.size) return;
    if (isPermanent(error)) return disable();
    if (++channelState.failures >= MAX_FAILURES) {
      return channel === 'gateway_team' ? dropTeamFeed() : disable();
    }
    // An initial failure has no epoch to resume. Retry independently of the live stream.
    if (channel === 'gateway_team') {
      setTimeout(() => {
        if (channels.get(channel) === channelState) void reloadChannel(channel);
      }, 2_000 * channelState.failures);
      return;
    }
  }
  restartStream(channelState.failures ? 2_000 * channelState.failures : 100);
}

async function connect() {
  const active = [...channels].filter(([, s]) => s.subscribers.size && s.epoch);
  if (!active.length || stream) return;
  const controller = new AbortController();
  stream = controller;
  const from = active.map(([channel, s]) => `${channel}:${s.epoch}:${s.version}`).join(',');
  let healthy = false;
  try {
    const response = await apiFetch('/api/inbox/stream?from=' + encodeURIComponent(from), { signal: controller.signal, cache: 'no-store' });
    if ([401, 403, 503].includes(response.status)) { disable(); return; }
    if (!response.ok || !response.body) throw new Error('inbox stream HTTP ' + response.status);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      healthy = true;
      streamFailures = 0;
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        let event = 'message';
        const data: string[] = [];
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data.push(line.slice(5).trim());
        }
        if (!data.length) continue; // comment / keep-alive
        const payload = JSON.parse(data.join('\n')) as { channel: FeedChannel; version?: number; changes?: WireChange[] };
        if (event === 'changes' && payload.version != null) applyChanges(payload.channel, payload.version, payload.changes ?? []);
        else if (event === 'stale' || event === 'failed') void reloadChannel(payload.channel);
      }
    }
  } catch (error) {
    if (controller.signal.aborted) return;
    console.warn('[inbox-feed] stream interrupted', error);
  } finally {
    if (stream === controller) stream = null;
  }
  if (controller.signal.aborted || reconnectTimer) return;
  // The server ends every stream after a few minutes: resume at once. Errors back off.
  if (healthy) restartStream(0);
  else if (++streamFailures >= MAX_FAILURES) {
    // Retry a failing shared stream without the optional channel before falling back.
    if (active.some(([channel]) => channel === 'gateway_team')) {
      streamFailures = 0;
      dropTeamFeed();
    } else disable();
  }
  else restartStream(Math.min(30_000, 1_000 * 2 ** streamFailures));
}

/** Subscribes to one channel's list. `fail` runs if the feed gives up (switch to Firestore). */
export function subscribeInboxFeed(channel: FeedChannel, view: FeedView, next: (s: ConversationSnapshot) => void, fail: () => void): () => void {
  if (retainTimer) { clearTimeout(retainTimer); retainTimer = null; }
  const channelState = state(channel);
  const sub: Subscriber = { view, shown: new Map(), next, fail };
  channelState.subscribers.add(sub);
  const widerThanLoaded = channelState.loadedSince != null && (view.sinceMs == null || view.sinceMs < channelState.loadedSince);
  if (channelState.epoch && !widerThanLoaded) {
    // Show what we kept right away; the stream replays anything missed since.
    queueMicrotask(() => { if (channelState.subscribers.has(sub)) emit(channelState, sub, true); });
    if (channel === 'gateway_team' || (!stream && !reconnectTimer)) restartStream();
  } else if (channel === 'gateway_team') {
    if (!channelState.loading) void reloadChannel(channel);
  } else {
    loadFull(channel).then(() => restartStream(), (error) => {
      if (isPermanent(error) || ++channelState.failures >= MAX_FAILURES) disable();
      else void reloadChannel(channel);
    });
  }
  return () => {
    channelState.subscribers.delete(sub);
    if (channel === 'gateway_team' && !channelState.subscribers.size && channels.get(channel) === channelState) {
      dropTeamFeed();
    }
    if ([...channels.values()].some((s) => s.subscribers.size)) return;
    stopStream();
    retainTimer = setTimeout(() => { channels.clear(); retainTimer = null; }, RETAIN_MS);
  };
}

/** Extra rows only while the shared feed is available. No direct Firestore listener. */
export function subscribeOptionalInboxFeed(channel: 'gateway_team', view: FeedView, next: Subscriber['next'], fail: () => void): () => void {
  if (Date.now() < disabledUntil) return () => {};
  return subscribeInboxFeed(channel, view, next, fail);
}

/**
 * The inbox's «newest conversations» listener: the shared feed when `view` is given (desktop and
 * compact lists), the direct Firestore query otherwise (month filter) or as the fallback.
 */
export function listenRecentConversations(opts: {
  channel: FeedChannel;
  query: Query;
  view: FeedView | null;
  next: (snapshot: ConversationSnapshot) => void;
  error: (error: Error) => void;
}): () => void {
  const direct = () => onSnapshot(opts.query, opts.next as (s: QuerySnapshot) => void, opts.error);
  if (!opts.view || Date.now() < disabledUntil) return direct();
  let unsubscribe = subscribeInboxFeed(opts.channel, opts.view, opts.next, () => { unsubscribe = direct(); });
  return () => unsubscribe();
}
