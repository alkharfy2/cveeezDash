import type { Firestore } from 'firebase-admin/firestore';
/** Minimal in-memory snapshot/transaction fake. MVCC races themselves are tested on the emulator. */
export function memoryBriefDb() {
  let sequence = 0;
  const rows = new Map<string, { version: number; value: Record<string, unknown> }>();
  const reads: Record<string, number> = {};
  const put = (path: string, value: Record<string, unknown>) => { rows.set(path, { version: ++sequence, value: structuredClone(value) }); };
  const snapshot = (path: string) => {
    reads[path] = (reads[path] ?? 0) + 1;
    const row = rows.get(path), version = row?.version;
    const value = row && structuredClone(row.value);
    return { exists: !!row, data: () => value, updateTime: { version,
      isEqual: (other: { version: number }) => other.version === version } };
  };
  const ref = (path: string) => ({ path, get: async () => snapshot(path) });
  const db = { collection: (name: string) => ({ doc: (id: string) => ref(`${name}/${id}`) }),
    runTransaction: async <T>(run: (tx: unknown) => Promise<T>) => run({
      get: async (r: { path: string }) => snapshot(r.path),
      set: (r: { path: string }, value: Record<string, unknown>) => put(r.path, value),
      create: (r: { path: string }, value: Record<string, unknown>) => {
        if (rows.has(r.path)) throw new Error('Already exists');
        put(r.path, value);
      },
    }) } as unknown as Firestore;
  return { db, put, reads, data: (path: string) => rows.get(path)?.value };
}
