// Shared Firebase Admin SDK initializer (server-only).
// Replaces the ad-hoc getAdmin() helpers duplicated across API routes.
import { initializeApp, getApps, getApp, cert, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

/** Get (or lazily initialize) the singleton Firebase Admin app. */
export function getAdminApp(): App {
  if (getApps().length > 0) return getApp();

  // Preferred: full service-account JSON in one env var.
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) return initializeApp({ credential: cert(JSON.parse(json)) });

  // Fallback: discrete env vars (projectId / clientEmail / privateKey).
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');

  return initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID!,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
      privateKey,
    }),
  });
}

/** Admin Auth instance bound to the singleton app. */
export function getAdminAuth() {
  return getAuth(getAdminApp());
}

/** Admin Firestore instance bound to the singleton app. */
export function getAdminDb() {
  return getFirestore(getAdminApp());
}
