import type { Firestore, Query } from 'firebase-admin/firestore';

export function isSanadJobCollection(collection: string): boolean {
  return collection === 'sanad_vacancies' || collection === 'sanad_postings';
}

export function mcpJobVisible(collection: string, data: { synthetic?: unknown } | undefined): boolean {
  return !isSanadJobCollection(collection) || data?.synthetic !== true;
}

/** Count the complement at one read snapshot, including legacy real documents without a marker. */
export async function countMcpJobs(db: Firestore, query: Query): Promise<number> {
  return db.runTransaction(async tx => {
    const [all, synthetic] = await Promise.all([
      tx.get(query.count()), tx.get(query.where('synthetic', '==', true).count()),
    ]);
    return all.data().count - synthetic.data().count;
  }, { readOnly: true });
}
