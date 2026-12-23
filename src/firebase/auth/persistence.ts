import { browserLocalPersistence, browserSessionPersistence, indexedDBLocalPersistence, type Persistence } from 'firebase/auth';
import { Capacitor } from '@capacitor/core';

/**
 * Where the login session is kept, best first.
 *
 * On the web localStorage comes before IndexedDB: when the computer's disk is nearly full, Chrome
 * deletes a site's IndexedDB every ~30 minutes, and Firebase reads the missing key as a sign-out
 * (owner's machine, Dec 23 2026). localStorage is not part of that cleanup. An existing IndexedDB
 * session is moved over by the SDK on the next page load. The native app keeps IndexedDB first.
 */
export function authPersistenceOrder(): Persistence[] {
  return Capacitor.isNativePlatform()
    ? [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence]
    : [browserLocalPersistence, indexedDBLocalPersistence, browserSessionPersistence];
}
