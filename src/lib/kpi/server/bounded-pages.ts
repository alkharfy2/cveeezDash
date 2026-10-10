import type { Query, QueryDocumentSnapshot } from 'firebase-admin/firestore';

// Callers supply a stable order (document id, or indexed date then document id).
// The extra row distinguishes an exact ceiling from overflow without partial sums.
export async function boundedPages(query: Query, ceiling: number, message: string) {
  const docs: QueryDocumentSnapshot[] = [];
  let cursor: QueryDocumentSnapshot | undefined;
  while (true) {
    const size = Math.min(500, ceiling + 1 - docs.length);
    const page = await (cursor ? query.startAfter(cursor) : query).limit(size).get();
    docs.push(...page.docs);
    if (docs.length > ceiling) throw new RangeError(message);
    if (page.docs.length < size) return { docs, size: docs.length };
    cursor = page.docs[page.docs.length - 1];
  }
}
