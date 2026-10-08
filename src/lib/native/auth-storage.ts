'use client';

import { Capacitor } from '@capacitor/core';

const KEY_EMAIL = 'cveeez_auth_email';
const KEY_PASSWORD = 'cveeez_auth_password';

/**
 * Store login credentials securely on the device.
 * On Android, Capacitor Preferences uses EncryptedSharedPreferences (encrypted at rest by Android Keystore).
 * This guarantees auth persistence across app restarts even when WebView storage is cleared.
 */
export async function saveCredentials(email: string, password: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    const { Preferences } = await import('@capacitor/preferences');
    await Preferences.set({ key: KEY_EMAIL, value: email });
    await Preferences.set({ key: KEY_PASSWORD, value: password });
  } catch (err) {
    console.warn('[auth-storage] save failed', err);
  }
}

export async function loadCredentials(): Promise<{ email: string; password: string } | null> {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    const { Preferences } = await import('@capacitor/preferences');
    const { value: email } = await Preferences.get({ key: KEY_EMAIL });
    const { value: password } = await Preferences.get({ key: KEY_PASSWORD });
    if (email && password) return { email, password };
    return null;
  } catch (err) {
    console.warn('[auth-storage] load failed', err);
    return null;
  }
}

export async function clearCredentials(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    const { Preferences } = await import('@capacitor/preferences');
    await Preferences.remove({ key: KEY_EMAIL });
    await Preferences.remove({ key: KEY_PASSWORD });
  } catch (err) {
    console.warn('[auth-storage] clear failed', err);
  }
}
