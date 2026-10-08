'use client';

import { Capacitor } from '@capacitor/core';
import { getAuth, signInWithCustomToken, signInWithEmailAndPassword } from 'firebase/auth';
import { getApps, getApp } from 'firebase/app';

let bridgedOnce = false;
let bridgePromise: Promise<{ bridged: boolean; reason?: string }> | null = null;

/**
 * Returns a singleton promise that resolves when the bridge attempt completes.
 * Use this to await the bridge before checking auth state on app start.
 */
export function getBridgePromise(): Promise<{ bridged: boolean; reason?: string }> {
  if (!bridgePromise) bridgePromise = bridgeNativeAuthToJsSdk();
  return bridgePromise;
}

/**
 * Bridges native Firebase Auth (Android Keystore) to Firebase JS SDK.
 * Called on app start: if the native plugin reports a signed-in user but JS SDK is logged out,
 * exchange the native ID token for a custom token and sign JS SDK in.
 *
 * This solves the WebView persistence problem where JS SDK auth state is lost on app close.
 */
export async function bridgeNativeAuthToJsSdk(): Promise<{ bridged: boolean; reason?: string }> {
  if (!Capacitor.isNativePlatform()) return { bridged: false, reason: 'not_native' };
  if (bridgedOnce) return { bridged: false, reason: 'already_attempted' };
  bridgedOnce = true;

  try {
    const app = getApps().length ? getApp() : null;
    if (!app) return { bridged: false, reason: 'firebase_not_init' };

    const auth = getAuth(app);

    // If JS SDK already has a user, no bridge needed
    if (auth.currentUser) return { bridged: false, reason: 'js_already_signed_in' };

    // STRATEGY 1: Try native plugin → custom token bridge
    try {
      const { FirebaseAuthentication } = await import('@capacitor-firebase/authentication');
      const { user: nativeUser } = await FirebaseAuthentication.getCurrentUser();
      if (nativeUser) {
        const { token: idToken } = await FirebaseAuthentication.getIdToken({ forceRefresh: false });
        if (idToken) {
          const res = await fetch('/api/auth/exchange-token', {
            method: 'POST',
            headers: { Authorization: `Bearer ${idToken}` },
          });
          if (res.ok) {
            const { customToken } = await res.json();
            const result = await signInWithCustomToken(auth, customToken);
            console.log('[auth-bridge] strategy 1 success (native→custom token), uid:', result.user.uid);
            return { bridged: true, reason: 'native_plugin' };
          }
        }
      }
    } catch (err) {
      console.warn('[auth-bridge] strategy 1 failed:', err);
    }

    // STRATEGY 2: Fallback — use stored credentials from secure Preferences
    try {
      const { loadCredentials } = await import('./auth-storage');
      const creds = await loadCredentials();
      if (creds) {
        const result = await signInWithEmailAndPassword(auth, creds.email, creds.password);
        console.log('[auth-bridge] strategy 2 success (stored credentials), uid:', result.user.uid);
        return { bridged: true, reason: 'stored_credentials' };
      }
    } catch (err) {
      console.warn('[auth-bridge] strategy 2 failed:', err);
    }

    return { bridged: false, reason: 'no_credentials_available' };
  } catch (err) {
    bridgedOnce = false; // Allow retry on next mount
    console.warn('[auth-bridge] failed:', err);
    return { bridged: false, reason: String(err) };
  }
}
