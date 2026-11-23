import { FieldValue, type Firestore } from 'firebase-admin/firestore';

/** Minimal in-memory document/transaction fake; no SDK clients or network operations. */
export function memoryCvDb(initial: Record<string, Record<string, unknown>> = {}) {
  const docs = new Map(Object.entries(structuredClone(initial)));
  let configReads = 0, serial: Promise<unknown> = Promise.resolve();
  const snapshot = (path: string) => {
    if (path === 'sanad_config/tailor') configReads++;
    return { exists: docs.has(path), data: () => structuredClone(docs.get(path)) };
  };
  const update = (path: string, values: Record<string, unknown>) => {
    const data = docs.get(path); if (!data) throw new Error('missing fake doc');
    for (const [key, value] of Object.entries(values)) {
      const keys = key.split('.'), last = keys.pop()!;
      let node = data;
      for (const k of keys) { node[k] ??= {}; node = node[k] as Record<string, unknown>; }
      if (value instanceof FieldValue) delete node[last]; else node[last] = structuredClone(value);
    }
  };
  const ref = (path: string) => ({ path, get: async () => snapshot(path), update: async (values: Record<string, unknown>) => update(path, values) });
  const db = { collection: (collection: string) => ({ doc: (id: string) => ref(`${collection}/${id}`) }), doc: ref,
    runTransaction: <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const next = serial.then(async () => {
        const writes: (() => void)[] = [];
        const result = await fn({ get: async (r: { path: string }) => snapshot(r.path),
          update: (r: { path: string }, values: Record<string, unknown>) => writes.push(() => update(r.path, values)) });
        writes.forEach(write => write()); return result;
      });
      serial = next.catch(() => undefined); return next;
    } } as unknown as Firestore;
  return { db, docs, get configReads() { return configReads; } };
}
