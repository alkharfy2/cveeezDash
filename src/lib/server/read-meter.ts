// Firestore read meter: counts the document reads this server is billed for, per route and
// collection, and adds them to one `ops_read_meter/{business day}` document every 3 minutes
// (≤480 writes a day). Browser tabs report their own listener reads through /api/read-meter.
//
// Why: the bill only says "reads", never which page made them. Patching the Admin SDK once
// (from instrumentation.ts) answers that for every route without touching any of them.
//
// Billing rules mirrored here: a query bills one read per returned document (minimum 1); a
// document lookup bills 1 even when missing; a count() bills 1 per 1,000 index entries; a live
// listener bills its initial result, then one read per changed document.
// Transactions read through internal readers, so they are patched separately with no overlap.
import { DocumentReference, FieldValue, Firestore, Query, Transaction } from 'firebase-admin/firestore';
import { workAsyncStorage } from 'next/dist/server/app-render/work-async-storage.external';
import { getAdminDb } from '../firebase-admin';
import { businessYmd } from '../tz';

export const READ_METER_COLLECTION = 'ops_read_meter';
const FLUSH_MS = 3 * 60_000;

interface Counter { reads: number; calls: number }
interface MeterState { pending: Map<string, Counter>; flushing: Promise<void> | null; installed: boolean }
// instrumentation.ts and each route bundle get their own copy of this module; the tally must
// be one per process, so it lives on globalThis.
const STATE = Symbol.for('cveeez.readMeter');
const holder = globalThis as unknown as Record<symbol, MeterState | undefined>;
const state: MeterState = holder[STATE] ??= { pending: new Map(), flushing: null, installed: false };
const pending = state.pending;

/** The App Router route serving this request ('/api/today'), or 'background' outside one. */
function currentRoute(): string {
  try {
    return workAsyncStorage.getStore()?.route || 'background';
  } catch {
    return 'background';
  }
}

/** Collection id of a query, collection, document or aggregate (labels only — never throws). */
function collectionOf(target: unknown): string {
  try {
    const t = target as { _queryOptions?: { collectionId?: string }; parent?: { id?: string }; _query?: unknown };
    if (t._queryOptions?.collectionId) return t._queryOptions.collectionId;
    if (t.parent?.id) return t.parent.id;
    if (t._query) return collectionOf(t._query);
  } catch { /* label only */ }
  return '?';
}

/** Adds reads under `source|collection|kind`. Also used for browser tallies (source 'web:/page'). */
export function recordReads(source: string, collection: string, kind: string, reads: number, calls = 1): void {
  if (!(reads > 0)) return;
  const key = `${source}|${collection}|${kind}`;
  const counter = pending.get(key);
  if (counter) { counter.reads += reads; counter.calls += calls; }
  else pending.set(key, { reads, calls });
}

const countReads = (count: unknown) => typeof count === 'number' ? Math.max(1, Math.ceil(count / 1000)) : 1;

export async function flushReadMeter(): Promise<void> {
  if (state.flushing) return state.flushing;
  if (!pending.size) return;
  const batch = [...pending];
  pending.clear();
  const reads: Record<string, FieldValue> = {};
  const calls: Record<string, FieldValue> = {};
  let total = 0;
  for (const [key, counter] of batch) {
    reads[key] = FieldValue.increment(counter.reads);
    calls[key] = FieldValue.increment(counter.calls);
    total += counter.reads;
  }
  state.flushing = getAdminDb().collection(READ_METER_COLLECTION).doc(businessYmd())
    .set({ reads, calls, total: FieldValue.increment(total), updatedAt: FieldValue.serverTimestamp() }, { merge: true })
    .then(() => undefined, (error) => {
      // Keep the tally for the next attempt rather than losing minutes of evidence.
      for (const [key, counter] of batch) {
        const [source, collection, kind] = key.split('|');
        recordReads(source, collection, kind, counter.reads, counter.calls);
      }
      console.warn('[read-meter] flush failed', error);
    })
    .finally(() => { state.flushing = null; });
  return state.flushing;
}

/** Counts not yet flushed — the admin view adds these to today's stored totals. */
export function pendingReadCounts(): Record<string, Counter> {
  return Object.fromEntries([...pending].map(([key, counter]) => [key, { ...counter }]));
}

export function installReadMeter(): void {
  if (state.installed || process.env.READ_METER === 'off') return;
  state.installed = true;

  type Snap = { size?: number; docChanges?: () => unknown[]; data?: () => Record<string, unknown> };

  const query = Query.prototype as unknown as { get(): Promise<Snap> };
  const queryGet = query.get;
  query.get = async function (this: unknown) {
    const route = currentRoute();
    const snap = await queryGet.call(this);
    recordReads(route, collectionOf(this), 'get', Math.max(1, snap.size ?? 0));
    return snap;
  };

  // DocumentReference.get() is getAll(this) underneath, so this one patch covers both.
  const firestore = Firestore.prototype as unknown as { getAll(...args: unknown[]): Promise<unknown[]> };
  const getAll = firestore.getAll;
  firestore.getAll = async function (this: unknown, ...args: unknown[]) {
    const route = currentRoute();
    const docs = await getAll.apply(this, args);
    recordReads(route, collectionOf(args[0]), 'doc', docs.length);
    return docs;
  };

  // AggregateQuery is a type-only export at runtime, so its prototype is taken from the first
  // count()/aggregate() result instead.
  let aggregateProto: { get(): Promise<Snap> } | null = null;
  const patchAggregate = (instance: object) => {
    if (aggregateProto) return;
    aggregateProto = Object.getPrototypeOf(instance) as { get(): Promise<Snap> };
    const aggregateGet = aggregateProto.get;
    aggregateProto.get = async function (this: unknown) {
      const route = currentRoute();
      const snap = await aggregateGet.call(this);
      recordReads(route, collectionOf(this), 'count', countReads(snap.data?.().count));
      return snap;
    };
  };
  const aggregating = Query.prototype as unknown as Record<'count' | 'aggregate', (...args: unknown[]) => object>;
  for (const name of ['count', 'aggregate'] as const) {
    const original = aggregating[name];
    aggregating[name] = function (this: unknown, ...args: unknown[]) {
      const result = original.apply(this, args);
      patchAggregate(result);
      return result;
    };
  }
  const isAggregate = (target: unknown) => !!aggregateProto && !!target && Object.getPrototypeOf(target) === aggregateProto;

  for (const proto of [Query.prototype, DocumentReference.prototype] as unknown as Array<{
    onSnapshot(onNext: (snap: Snap) => void, onError?: (error: Error) => void): () => void;
  }>) {
    const onSnapshot = proto.onSnapshot;
    proto.onSnapshot = function (this: unknown, onNext, onError) {
      // Snapshots arrive outside the request, so the route is captured when listening starts.
      const route = currentRoute();
      const collection = collectionOf(this);
      let first = true;
      return onSnapshot.call(this, (snap: Snap) => {
        const changed = snap.docChanges ? snap.docChanges().length : 1;
        recordReads(route, collection, 'live', first ? Math.max(1, changed) : changed);
        first = false;
        onNext(snap);
      }, onError);
    };
  }

  const transaction = Transaction.prototype as unknown as {
    get(target: unknown): Promise<Snap>;
    getAll(...args: unknown[]): Promise<unknown[]>;
  };
  const transactionGet = transaction.get;
  transaction.get = async function (this: unknown, target: unknown) {
    const route = currentRoute();
    const result = await transactionGet.call(this, target);
    const reads = isAggregate(target) ? countReads(result.data?.().count)
      : target instanceof Query ? Math.max(1, result.size ?? 0) : 1;
    recordReads(route, collectionOf(target), 'tx', reads);
    return result;
  };
  const transactionGetAll = transaction.getAll;
  transaction.getAll = async function (this: unknown, ...args: unknown[]) {
    const route = currentRoute();
    const docs = await transactionGetAll.apply(this, args);
    recordReads(route, collectionOf(args[0]), 'tx', docs.length);
    return docs;
  };

  // No SIGTERM hook: a listener would replace Node's default exit. A deploy loses ≤3 minutes.
  setInterval(() => { void flushReadMeter(); }, FLUSH_MS).unref?.();
}
