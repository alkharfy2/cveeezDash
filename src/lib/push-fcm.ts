import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { getApps } from 'firebase-admin/app';

interface PushOptions {
  userIds: string[];
  title: string;
  body: string;
  conversationId?: string;
  link?: string;
}

export async function sendPushToUsers({ userIds, title, body, conversationId }: PushOptions): Promise<void> {
  if (!userIds.length) return;
  if (getApps().length === 0) return;

  try {
    const db = getFirestore();
    const tokens: string[] = [];
    const tokenToDevice: Map<string, { uid: string; deviceId: string }> = new Map();

    for (const uid of userIds) {
      const snap = await db.collection('users').doc(uid).collection('devices').get();
      snap.forEach((d) => {
        const t = d.data()?.fcmToken;
        if (typeof t === 'string' && t) {
          tokens.push(t);
          tokenToDevice.set(t, { uid, deviceId: d.id });
        }
      });
    }

    if (tokens.length === 0) return;

    const messaging = getMessaging();
    const result = await messaging.sendEachForMulticast({
      tokens,
      notification: { title, body },
      data: conversationId ? { conversationId } : undefined,
      android: {
        priority: 'high',
        notification: { channelId: 'whatsapp_messages', sound: 'default' },
      },
    });

    const cleanups: Promise<unknown>[] = [];
    result.responses.forEach((r, i) => {
      if (!r.success && r.error) {
        const code = r.error.code;
        if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') {
          const dev = tokenToDevice.get(tokens[i]);
          if (dev) {
            cleanups.push(db.collection('users').doc(dev.uid).collection('devices').doc(dev.deviceId).delete());
          }
        }
      }
    });
    if (cleanups.length) await Promise.allSettled(cleanups);
  } catch (err) {
    console.error('[push-fcm] error', err);
  }
}
