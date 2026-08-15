/**
 * `adminDb` / `adminAuth` — DASHBOARD SHIM for the ported cv-v2 server code.
 *
 * The site exports these as eagerly-initialised module constants; the dashboard
 * exposes the same instances through `getAdminDb()` / `getAdminAuth()` in
 * src/lib/firebase-admin.ts. Four ported files import the constants.
 *
 * Getters rather than constants, deliberately: `getAdminApp()` reads the service
 * account out of process.env at call time, and a module-level constant here
 * would initialise the Admin SDK at IMPORT time — which happens during the
 * build, when those variables are not set. That fails the build rather than the
 * request, and the error names neither this file nor the real cause.
 */

import { getAdminApp, getAdminAuth, getAdminDb } from '@/lib/firebase-admin';
import type { Auth } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';

/** Lazily resolves to the one Admin app the rest of the dashboard uses. */
export const adminDb: Firestore = new Proxy({} as Firestore, {
  get(_t, prop, receiver) {
    return Reflect.get(getAdminDb() as unknown as object, prop, receiver);
  },
});

export const adminAuth: Auth = new Proxy({} as Auth, {
  get(_t, prop, receiver) {
    return Reflect.get(getAdminAuth() as unknown as object, prop, receiver);
  },
});

/** The Admin app itself —  needs it to reach a bucket. */
export const adminApp = new Proxy({} as ReturnType<typeof getAdminApp>, {
  get(_t, prop, receiver) {
    return Reflect.get(getAdminApp() as unknown as object, prop, receiver);
  },
});
