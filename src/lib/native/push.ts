'use client';

import { Capacitor } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { PushNotifications, type Token, type PushNotificationSchema, type ActionPerformed } from '@capacitor/push-notifications';
import { getFirestore, doc, setDoc, serverTimestamp } from 'firebase/firestore';
import { getApps, getApp } from 'firebase/app';
import { playAlertSound } from '@/lib/alert-sound';
import { shouldRingLoud, URGENT_CHANNEL_ID } from '@/lib/push-channel';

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
    // With the app open Android shows NO system notification (and so no channel sound) for an FCM
    // notification message — this is the only place the customer alert can still be heard. The
    // Firestore listener in the sidebar may fire for the same message; playAlertSound de-dupes.
    const { event, audience } = notification.data ?? {};
    if (shouldRingLoud(event, audience === 'admin' ? 'admin' : 'direct')) void playAlertSound();
  });

  PushNotifications.addListener('pushNotificationActionPerformed', (action: ActionPerformed) => {
    const conversationId = action.notification.data?.conversationId;
    if (conversationId && typeof window !== 'undefined') {
      window.location.href = `/dashboard/whatsapp?conversation=${conversationId}`;
    }
  });
}

/** `whatsapp_urgent` when the installed APK created that channel, otherwise null. Never throws. */
async function installedAlertChannel(): Promise<string | null> {
  try {
    const { channels } = await PushNotifications.listChannels();
    return channels.some((c) => c.id === URGENT_CHANNEL_ID) ? URGENT_CHANNEL_ID : null;
  } catch {
    return null;
  }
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
            // Which loud channel THIS install actually has (null on an APK from before it existed) —
            // the server only targets `whatsapp_urgent` for devices that report it. See push-channel.ts.
            alertChannel: await installedAlertChannel(),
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
