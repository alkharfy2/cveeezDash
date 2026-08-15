/**
 * `auth` singleton — DASHBOARD SHIM for the ported cv-v2 editor.
 *
 * The site exposes a module-level `auth` from `@/firebase/config`; the
 * dashboard instead hands an Auth instance out of `initializeFirebase()` and
 * consumes it through React context. Three ported editor files reach for
 * `auth.currentUser` outside React (inside async click handlers) to mint an ID
 * token for an API call, which the context cannot serve.
 *
 * So this re-exposes the SAME instance the rest of the app uses. It does not
 * create a second Firebase app: `initializeFirebase()` reuses the existing one
 * via `getApps().length ? getApp() : initializeApp(...)`, and a second auth
 * instance would silently hold a different session — the user would look signed
 * in in the UI and signed out to these three buttons.
 *
 * Lazy on purpose: importing this at module scope on the server would try to
 * initialise the client SDK during SSR.
 */

import type { Auth } from 'firebase/auth';
import type { Firestore } from 'firebase/firestore';
import type { FirebaseStorage } from 'firebase/storage';
import { initializeFirebase } from '@/firebase';

let cached: Auth | null = null;

function resolveAuth(): Auth {
  if (!cached) cached = initializeFirebase().auth;
  return cached;
}

/**
 * A thin stand-in exposing only what the ported editor actually touches.
 *
 * Deliberately not the full Auth object: a Proxy over everything would let
 * future upstream code reach APIs this shim has not been reasoned about, and
 * the failure would appear as a runtime crash inside a copied file.
 */
export const auth = {
  get currentUser() {
    return resolveAuth().currentUser;
  },
};

/**
 * Firestore and Storage, for ported service files.
 *
 * ⚠️ `db` here is the CLIENT SDK, and firestore.rules denies client writes to
 * `cv_documents` outright. The two ported services that use it (versions,
 * cover-letters) therefore READ fine and will be denied on write — which is the
 * intended shape: every write in this feature goes through an Admin-SDK route
 * that re-authorises against the task. Exported so those files compile and
 * their read paths work, not as a sanctioned write channel.
 */
export const db: Firestore = new Proxy({} as Firestore, {
  get(_t, prop, receiver) {
    return Reflect.get(initializeFirebase().firestore as unknown as object, prop, receiver);
  },
});

/**
 * Firebase Storage — present so `import/client-upload.ts` compiles.
 *
 * The dashboard stores every file in Cloudflare R2, not Firebase Storage, so
 * nothing should actually upload through this. The editor's own photo upload
 * goes to /api/profile-upload (see src/services/storage.ts).
 */
export const storage: FirebaseStorage = new Proxy({} as FirebaseStorage, {
  get(_t, prop, receiver) {
    return Reflect.get(initializeFirebase().storage as unknown as object, prop, receiver);
  },
});
