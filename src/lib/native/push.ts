'use client';

import { Capacitor } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { PushNotifications, type Token, type PushNotificationSchema, type ActionPerformed } from '@capacitor/push-notifications';
import { getFirestore, doc, setDoc, serverTimestamp } from 'firebase/firestore';
import { getApps, getApp } from 'firebase/app';

let initialized = false;
let listenersAdded = false;

export function resetPushInit() {
  initialized = false;
}

function addGlobalListeners() {
  if (listenersAdded) return;
  listenersAdded = true;

  PushNotifications.addListener('pushNotificationReceived', (notification: PushNotificationSchema) => {
    console.log('[push] received in foreground', notification);
  });

  PushNotifications.addListener('pushNotificationActionPerformed', (action: ActionPerformed) => {
    const conversationId = action.notification.data?.conversationId;
    if (conversationId && typeof window !== 'undefined') {
      window.location.href = `/dashboard/whatsapp?conversation=${conversationId}`;
    }
  });
}

export interface InitPushResult {
  success: boolean;
  reason?: string;
  token?: string;
}

export async function initPushNotifications(userId: string): Promise<InitPushResult> {
  if (!Capacitor.isNativePlatform()) return { success: false, reason: 'not_native' };
  if (!userId) return { success: false, reason: 'no_user_id' };
  if (initialized) return { success: true, reason: 'already_initialized' };

  const app = getApps().length ? getApp() : null;
  if (!app) return { success: false, reason: 'firebase_not_initialized' };
  const firestoreInstance = getFirestore(app);

  addGlobalListeners();

  // Request notification permission
  let permission;
  try {
    permission = await PushNotifications.requestPermissions();
  } catch (err) {
    return { success: false, reason: `permission_request_failed: ${String(err)}` };
  }

  if (permission.receive === 'denied') return { success: false, reason: 'permission_denied' };
  if (permission.receive !== 'granted') return { success: false, reason: `permission_${permission.receive}` };

  // Add listeners BEFORE calling register() to avoid race condition
  return new Promise<InitPushResult>((resolve) => {
    let resolved = false;
    let registrationHandle: PluginListenerHandle | undefined;
    let errorHandle: PluginListenerHandle | undefined;

    const cleanup = () => {
      try { registrationHandle?.remove(); } catch {}
      try { errorHandle?.remove(); } catch {}
    };

    const finish = (result: InitPushResult) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timeout);
      cleanup();
      if (result.success) initialized = true;
      resolve(result);
    };

    const timeout = setTimeout(() => {
      finish({ success: false, reason: 'registration_timeout_30s' });
    }, 30000);

    PushNotifications.addListener('registration', async (token: Token) => {
      try {
        const deviceId = token.value.slice(-16);
        await setDoc(
          doc(firestoreInstance, 'users', userId, 'devices', deviceId),
          {
            fcmToken: token.value,
            platform: Capacitor.getPlatform(),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
        console.log('[push] token saved successfully:', deviceId);
        finish({ success: true, token: token.value });
      } catch (err) {
        finish({ success: false, reason: `firestore_save_failed: ${String(err)}` });
      }
    }).then((h) => { registrationHandle = h; }).catch((err) => {
      finish({ success: false, reason: `add_registration_listener_failed: ${String(err)}` });
    });

    PushNotifications.addListener('registrationError', (err) => {
      finish({ success: false, reason: `registration_error: ${JSON.stringify(err)}` });
    }).then((h) => { errorHandle = h; }).catch((err) => {
      finish({ success: false, reason: `add_error_listener_failed: ${String(err)}` });
    });

    // Trigger FCM registration — listeners are ready
    PushNotifications.register().catch((err) => {
      finish({ success: false, reason: `register_call_failed: ${String(err)}` });
    });
  });
}
