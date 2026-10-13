'use client';
// Browser half of the Firestore read meter (server half: src/lib/server/read-meter.ts).
// Counts what this tab's listeners were billed for and reports the tally every 3 minutes and
// when the tab is hidden. One small POST per tab per few minutes; no Firestore writes here.
//
// Counting rule: a snapshot served from the local cache is free; a server snapshot bills its
// changed documents (the whole result on a first load). Local-write echoes are skipped. A
// listener re-attached after 30+ minutes is billed in full but only its changes are visible
// here, so browser numbers are a lower bound.
import type { Query, DocumentReference } from 'firebase/firestore';
import { apiFetch } from './api-client';

const FLUSH_MS = 3 * 60_000;
const tally = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | null = null;
let hooked = false;

/** '/dashboard/tasks/AbC123…' → '/dashboard/tasks/:id' so pages group together. */
function page(): string {
  return window.location.pathname
    .split('/')
    .map(part => (part.length >= 16 || /\d{5,}/.test(part) ? ':id' : part))
    .join('/')
    .slice(0, 120) || '/';
}

/** Collection id of a query or reference — label only. */
export function collectionLabel(target: Query | DocumentReference | null | undefined): string {
  try {
    const t = target as unknown as { type?: string; id?: string; parent?: { id?: string }; _query?: { collectionGroup?: string | null; path?: { lastSegment?: () => string } } };
    if (t.type === 'collection' && t.id) return t.id;
    if (t.type === 'document' && t.parent?.id) return t.parent.id;
    const internal = t._query;
    const name = internal?.collectionGroup || internal?.path?.lastSegment?.();
    if (name) return name.replace(/[^\w-]/g, '').slice(0, 80) || 'query';
  } catch { /* label only */ }
  return 'query';
}

function flush(): void {
  if (timer) { clearTimeout(timer); timer = null; }
  if (!tally.size) return;
  const counts = Object.fromEntries(tally);
  tally.clear();
  void apiFetch('/api/read-meter', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ counts }),
    keepalive: true,
  }).catch(() => { /* diagnostics only */ });
}

function record(collection: string, kind: 'live', reads: number): void {
  if (typeof window === 'undefined' || !(reads > 0)) return;
  const key = `${page()}|${collection}|${kind}`;
  tally.set(key, (tally.get(key) ?? 0) + reads);
  if (!hooked) {
    hooked = true;
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  }
  timer ??= setTimeout(flush, FLUSH_MS);
}

/** Call from every onSnapshot callback (query or document snapshot). */
export function meterSnapshot(collection: string, snap: {
  metadata: { fromCache: boolean; hasPendingWrites: boolean };
  docChanges?: () => unknown[];
}): void {
  if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
  record(collection, 'live', snap.docChanges ? snap.docChanges().length : 1);
}
