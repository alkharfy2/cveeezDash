import assert from 'node:assert/strict';
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';

type Data = Record<string, unknown>;
type Ref = { path: string; id: string; get(): Promise<Snap>; update(data: Data): Promise<void>; set(data: Data): Promise<void> };
type Snap = { id: string; ref: Ref; exists: boolean; data(): Data | undefined };
// structuredClone strips the Firestore prototype from receipt timestamps.
function clone<T>(value: T): T {
  if (value instanceof Timestamp) return value;
  const copy = structuredClone(value);
  if (value && typeof value === 'object') {
    for (const [key, field] of Object.entries(value)) {
      if (field instanceof Timestamp) (copy as Data)[key] = field;
    }
  }
  return copy;
}
const field = (data: Data, key: string): unknown => key.split('.').reduce<unknown>((v, k) =>
  v && typeof v === 'object' ? (v as Data)[k] : undefined, data);
class Query {
  constructor(readonly store: SupplyMemory, readonly path: string, readonly filters: [string, string, unknown][] = [],
    readonly order: [string, string][] = [], readonly take = Infinity) {}
  doc(id: string) { return this.store.doc(`${this.path}/${id}`); }
  where(key: string, op: string, value: unknown) { return new Query(this.store, this.path, [...this.filters, [key, op, value]], this.order, this.take); }
  orderBy(key: unknown, direction = 'asc') { return new Query(this.store, this.path, this.filters,
    [...this.order, [typeof key === 'string' ? key : '__name__', direction]], this.take); }
  limit(n: number) { return new Query(this.store, this.path, this.filters, this.order, n); }
  async get(): Promise<{ docs: Snap[]; size: number; empty: boolean }> {
    const docs = [...this.store.docs].filter(([path, data]) => path.startsWith(`${this.path}/`)
      && path.split('/').length === this.path.split('/').length + 1 && this.filters.every(([key, op, expected]) => {
        const actual = field(data, key);
        if (actual === undefined) return false;
        if (op === 'in') return (expected as unknown[]).includes(actual);
        if (op === 'array-contains') return Array.isArray(actual) && actual.includes(expected);
        if (op === '==') return actual === expected;
        if (op === '>=') return (actual as number) >= (expected as number);
        if (op === '<=') return (actual as number) <= (expected as number);
        if (op === '<') return (actual as number) < (expected as number);
        throw new Error(`Unsupported test operator ${op}`);
      })).sort(([aPath, a], [bPath, b]) => {
        for (const [key, direction] of this.order) {
          const x = key === '__name__' ? aPath : field(a, key) as string;
          const y = key === '__name__' ? bPath : field(b, key) as string;
          if (x !== y) return (x! < y! ? -1 : 1) * (direction === 'desc' ? -1 : 1);
        }
        return aPath.localeCompare(bPath);
      }).slice(0, this.take).map(([path]) => this.store.snapshot(path));
    return { docs, size: docs.length, empty: !docs.length };
  }
}
/** Detached snapshots and buffered writes enforce Firestore's read-before-write contract. */
export class SupplyMemory {
  readonly docs = new Map<string, Data>();
  readonly db = this as unknown as Firestore;
  seed(path: string, data: object) { this.docs.set(path, clone(data) as Data); }
  snapshot(path: string): Snap {
    const data = clone(this.docs.get(path));
    return { id: path.split('/').at(-1)!, ref: this.doc(path), exists: data !== undefined, data: () => clone(data) };
  }
  doc(path: string): Ref {
    return { path, id: path.split('/').at(-1)!, get: async () => this.snapshot(path),
      update: async (data: Data) => this.write(path, data, true),
      set: async (data: Data) => this.seed(path, data) };
  }
  collection(path: string) { return new Query(this, path); }
  async getAll(...refs: ({ path: string } | { fieldMask: string[] })[]) {
    return refs.filter((r): r is { path: string } => 'path' in r).map(r => this.snapshot(r.path));
  }
  write(path: string, patch: Data, merge = false) {
    const data = merge ? clone(this.docs.get(path) ?? {}) : {};
    for (const [key, value] of Object.entries(patch)) {
      const keys = key.split('.'); let target = data;
      for (const k of keys.slice(0, -1)) target = (target[k] ??= {}) as Data;
      if (value instanceof FieldValue && value.isEqual(FieldValue.delete())) delete target[keys.at(-1)!];
      else if (value instanceof FieldValue && Array.isArray((value as unknown as { elements?: unknown[] }).elements)) {
        const old = target[keys.at(-1)!] as unknown[] | undefined;
        target[keys.at(-1)!] = [...new Set([...(old ?? []), ...(value as unknown as { elements: unknown[] }).elements])];
      } else target[keys.at(-1)!] = clone(value);
    }
    this.docs.set(path, data);
  }
  async runTransaction<T>(fn: (tx: unknown) => Promise<T>) {
    const writes: (() => void)[] = [];
    const get = async (ref: Query | { path: string }) => {
      assert.equal(writes.length, 0, 'Firestore read after write');
      return ref instanceof Query ? ref.get() : this.snapshot(ref.path);
    };
    const result = await fn({ get, getAll: (...refs: { path: string }[]) => Promise.all(refs.map(get)),
      update: (ref: { path: string }, data: Data) => writes.push(() => this.write(ref.path, data, true)),
      set: (ref: { path: string }, data: Data, opts?: { merge?: boolean; mergeFields?: string[] }) =>
        writes.push(() => this.write(ref.path, data, !!opts?.merge || !!opts?.mergeFields)),
      create: (ref: { path: string }, data: Data) => writes.push(() => { assert(!this.docs.has(ref.path)); this.seed(ref.path, data); }),
      delete: (ref: { path: string }) => writes.push(() => { this.docs.delete(ref.path); }),
    });
    writes.forEach(write => write()); return result;
  }
}
