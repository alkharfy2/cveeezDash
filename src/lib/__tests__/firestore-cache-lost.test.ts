/**
 * Dec 23 2026: Chrome deleted the dashboard's IndexedDB on a full disk — endless skeleton after login.
 *
 * Run: npx tsx src/lib/__tests__/firestore-cache-lost.test.ts
 */
import assert from 'node:assert';
import { isFirestoreCacheLost, reloadForLostCache } from '@/firebase/firestore/cache-lost';

// The exact message the SDK gave in the reproduction.
const lost = {
  code: 'unavailable',
  message: "Initialization of query 'Query(target=Target(users/u1, orderBy: [__name__ (asc)]); limitType=F)' failed: IndexedDbTransactionError: [code=unavailable]",
};
assert.equal(isFirestoreCacheLost(lost), true);
assert.equal(isFirestoreCacheLost({ code: 'unavailable', message: 'The service is currently unavailable.' }), false);
assert.equal(isFirestoreCacheLost({ code: 'permission-denied', message: 'Missing or insufficient permissions.' }), false);
assert.equal(isFirestoreCacheLost(null), false);

let reloads = 0;
const store = new Map<string, string>();
Object.assign(globalThis, {
  sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
  window: { location: { reload: () => { reloads++; } } },
});
assert.equal(reloadForLostCache(), true);
assert.equal(reloadForLostCache(), false, 'never loops');
assert.equal(reloads, 1);
Object.assign(globalThis, { sessionStorage: { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } } });
assert.equal(reloadForLostCache(), false, 'no memory of the reload → no reload');
assert.equal(reloads, 1);

console.log('✓ firestore-cache-lost');
