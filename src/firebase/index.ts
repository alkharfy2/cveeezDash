import { initializeApp, getApp, getApps, type FirebaseOptions } from 'firebase/app';
import { initializeAuth, getAuth, indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence, type Auth } from 'firebase/auth';
import { initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager } from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import { FirebaseProvider, useFirebaseApp, useFirestore, useAuth, useStorage } from './provider';
import { useCollection } from './firestore/use-collection';
import { useDoc } from './firestore/use-doc';
import { FirebaseClientProvider } from './client-provider';
import { useUser } from './auth/use-user';

const firebaseConfig: FirebaseOptions = {
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
};

let persistenceEnabled = false;

function initializeFirebase() {
  const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

  // Initialize auth with persistence priority list — synchronous, no race conditions
  // The first available persistence is used: IndexedDB (most reliable in Capacitor) → localStorage → session
  let auth: Auth;
  if (typeof window !== 'undefined') {
    try {
      auth = initializeAuth(app, {
        persistence: [
          indexedDBLocalPersistence,
          browserLocalPersistence,
          browserSessionPersistence,
        ],
      });
    } catch {
      // Already initialized (e.g. hot reload) — return existing
      auth = getAuth(app);
    }
  } else {
    auth = getAuth(app);
  }

  let firestore;
  // Use persistent local cache with multi-tab support (replaces deprecated enableIndexedDbPersistence)
  if (typeof window !== 'undefined' && !persistenceEnabled) {
    try {
      firestore = initializeFirestore(app, {
        localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
      });
      persistenceEnabled = true;
    } catch {
      // Firestore already initialized (e.g. hot reload), just get the existing instance
      firestore = getFirestore(app);
    }
  } else {
    firestore = getFirestore(app);
  }
  const storage = getStorage(app);

  return { app, auth, firestore, storage };
}

export {
  initializeFirebase,
  FirebaseProvider,
  FirebaseClientProvider,
  useCollection,
  useDoc,
  useUser,
  useFirebaseApp,
  useFirestore,
  useAuth,
  useStorage,
};
