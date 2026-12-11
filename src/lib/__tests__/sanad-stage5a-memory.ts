import { FieldValue, type Firestore } from 'firebase-admin/firestore';
type Data = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const field = (d: Data, key: string) => key.split('.').reduce((v, k) => v?.[k], d);
export class Stage5Memory {
  readonly rows = new Map<string, Data>();
  readonly db = this as unknown as Firestore;
  reads: string[] = [];
  writes = 0;
  failures = new Set<string>();
  seed(path: string, data: Data) { this.rows.set(path, data); }
  doc(path: string) {
    const store = this;
    return { path, id: path.split('/').at(-1)!, collection: (name: string) => store.collection(`${path}/${name}`),
      get: async () => store.snap(path),
      set: async (data: Data, opts?: { merge?: boolean }) => store.put(path, data, !!opts?.merge),
      update: async (data: Data) => store.put(path, data, true),
      create: async (data: Data) => { if (store.rows.has(path)) throw new Error('exists'); store.put(path, data); },
    };
  }
  snap(path: string) {
    this.reads.push(path);
    if (this.failures.has(path) || this.failures.has(path.split('/')[0])) throw new Error('synthetic_read_failure');
    const data = this.rows.get(path);
    return { id: path.split('/').at(-1)!, ref: this.doc(path), exists: !!data, data: () => data, get: (key: string) => data && field(data, key) };
  }
  put(path: string, patch: Data, merge = false) {
    this.writes++;
    const data = merge ? { ...this.rows.get(path) } : {};
    for (const [key, value] of Object.entries(patch)) {
      const keys = key.split('.'); let target = data;
      for (const key of keys.slice(0, -1)) target = target[key] = { ...target[key] };
      const last = keys.at(-1)!;
      if (value instanceof FieldValue && value.isEqual(FieldValue.delete())) delete target[last];
      else if (value instanceof FieldValue && value.isEqual(FieldValue.serverTimestamp())) target[last] = new Date();
      else target[last] = value;
    }
    this.rows.set(path, data);
  }
  collection(path: string) { return new MemoryQuery(this, path); }
  batch() {
    const pending: (() => void)[] = [];
    return { delete: (ref: { path: string }) => pending.push(() => { this.writes++; this.rows.delete(ref.path); }),
      update: (ref: { path: string }, data: Data) => pending.push(() => this.put(ref.path, data, true)),
      commit: async () => { pending.forEach(fn => fn()); } };
  }
  async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    const pending: (() => void)[] = [];
    const get = async (ref: { path: string }) => {
      if (pending.length) throw new Error('read_after_write');
      return this.snap(ref.path);
    };
    const result = await fn({ get, getAll: (...refs: { path: string }[]) => Promise.all(refs.map(get)),
      create: (ref: { path: string }, data: Data) => pending.push(() => this.put(ref.path, data)),
      update: (ref: { path: string }, data: Data) => pending.push(() => this.put(ref.path, data, true)),
      set: (ref: { path: string }, data: Data, opts?: { merge?: boolean }) => pending.push(() => this.put(ref.path, data, !!opts?.merge)),
    });
    pending.forEach(fn => fn()); return result;
  }
}
class MemoryQuery {
  constructor(readonly store: Stage5Memory, readonly path: string, readonly filters: [string, string, unknown][] = [],
    readonly take = Infinity, readonly cursor = '') {}
  doc(id = `synthetic_${this.store.rows.size}`) { return this.store.doc(`${this.path}/${id}`); }
  async add(data: Data) { const ref = this.doc(); await ref.set(data); return ref; }
  where(key: string, op: string, value: unknown) { return new MemoryQuery(this.store, this.path, [...this.filters, [key, op, value]], this.take, this.cursor); }
  orderBy() { return this; }
  startAfter(id: string) { return new MemoryQuery(this.store, this.path, this.filters, this.take, id); }
  limit(take: number) { return new MemoryQuery(this.store, this.path, this.filters, take, this.cursor); }
  async get() {
    this.store.reads.push(this.path);
    if (this.store.failures.has(this.path)) throw new Error('synthetic_read_failure');
    const docs = [...this.store.rows].filter(([path, data]) => path.startsWith(`${this.path}/`)
      && path.split('/').length === this.path.split('/').length + 1 && path.split('/').at(-1)! > this.cursor
      && this.filters.every(([key, op, expected]) => {
        const actual = field(data, key);
        if (op === 'in') return (expected as unknown[]).includes(actual);
        if (op === '<' || op === '<=') return typeof actual === 'number' && typeof expected === 'number'
          && (op === '<' ? actual < expected : actual <= expected);
        return actual === expected;
      }))
      .sort(([a], [b]) => a.localeCompare(b)).slice(0, this.take).map(([path]) => this.store.snap(path));
    return { docs, size: docs.length, empty: !docs.length };
  }
}
