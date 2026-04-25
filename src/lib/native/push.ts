'use client';

import { Capacitor } from '@capacitor/core';
import { PushNotifications, type Token, type PushNotificationSchema, type ActionPerformed } from '@capacitor/push-notifications';
import { getFirestore, doc, setDoc, serverTimestamp } from 'firebase/firestore';
import { getApps, getApp } from 'firebase/app';

let initialized = false;

export async function initPushNotifications(userId: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  if (initialized) return;
  if (!userId) return;

  initialized = true;

  const permission = await PushNotifications.requestPermissions();
  if (permission.receive !== 'granted') {
    console.warn('[push] permission not granted');
    return;
  }

  await PushNotifications.register();

  PushNotifications.addListener('registration', async (token: Token) => {
    try {
      const app = getApps().length ? getApp() : null;
      if (!app) {
        console.warn('[push] firebase not initialized, cannot save token');
        return;
      }
      const firestore = getFirestore(app);
      const deviceId = token.value.slice(-16);
      await setDoc(
        doc(firestore, 'users', userId, 'devices', deviceId),
        {
          fcmToken: token.value,
          platform: Capacitor.getPlatform(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    } catch (err) {
      console.error('[push] failed to save token', err);
    }
  });

  PushNotifications.addListener('registrationError', (err) => {
    console.error('[push] registration error', err);
  });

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
