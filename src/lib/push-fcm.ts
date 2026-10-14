import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { getApps } from 'firebase-admin/app';
import { getAdminApp } from './firebase-admin';
import type { NotificationEvent, NotificationPrefs } from './notification-prefs';
import { isEventEnabled } from './notification-prefs';
import { androidNotificationFor, type PushAudience } from './push-channel';

interface PushOptions {
  userIds: string[];
  title: string;
  body: string;
  conversationId?: string;
  link?: string;
  event?: NotificationEvent;
  includeAdmins?: boolean;
}

export async function getAdminUserIds(): Promise<string[]> {
  if (getApps().length === 0) return [];
  try {
    const db = getFirestore();
    const snap = await db.collection('users').where('role', '==', 'admin').get();
    const ids: string[] = [];
    snap.forEach((d) => {
      const uid = (d.data()?.uid as string) || d.id;
      if (uid) ids.push(uid);
    });
    return ids;
  } catch {
    return [];
  }
}

async function shouldNotifyUser(uid: string, event: NotificationEvent | undefined, isAdminContext: boolean): Promise<boolean> {
  if (!event) return true;
  try {
    const db = getFirestore();
    const prefDoc = await db.collection('users').doc(uid).collection('prefs').doc('notifications').get();
    const prefs = (prefDoc.exists ? prefDoc.data() : null) as NotificationPrefs | null;
    if (!prefs) return true;
    if (prefs.pushEnabled === false) return false;
    if (isAdminContext && prefs.events?.admin_all === true) return true;
    return isEventEnabled(prefs, event);
  } catch {
    return true;
  }
}

export async function sendPushToUsers({ userIds, title, body, conversationId, link, event, includeAdmins }: PushOptions): Promise<void> {
  // Previously this returned SILENTLY if Admin wasn't initialized — a leading
  // cause of "push just stopped". Initialize it ourselves so a library caller
  // (cron/webhook/server action) never needs to remember to bootstrap Admin.
  if (getApps().length === 0) {
    try {
      getAdminApp();
    } catch (initErr) {
      console.error('[push-fcm] Firebase Admin init FAILED — check FIREBASE_SERVICE_ACCOUNT / FIREBASE_PRIVATE_KEY on Vercel:', initErr);
      return;
    }
  }

  try {
    const db = getFirestore();

    // Build target user list, optionally including admins
    const targetSet = new Set<string>(userIds.filter(Boolean));
    if (includeAdmins) {
      const admins = await getAdminUserIds();
      admins.forEach((id) => targetSet.add(id));
    }
    if (targetSet.size === 0) return;

    console.log(`[push-fcm] event=${event} targets=${[...targetSet].join(',')} includeAdmins=${includeAdmins}`);

    // Filter by per-user preferences
    const allowedUsers: string[] = [];
    for (const uid of targetSet) {
      const isAdminContext = !userIds.includes(uid);
      const allowed = await shouldNotifyUser(uid, event, isAdminContext);
      if (allowed) allowedUsers.push(uid);
    }
    if (allowedUsers.length === 0) {
      console.log('[push-fcm] all users blocked by prefs, skipping');
      return;
    }

    const tokenToDevice: Map<string, { uid: string; deviceId: string }> = new Map();
    // Devices that reported the loud channel need their own multicast (the channel is per-message),
    // everyone else keeps the channel they always had.
    const groups = new Map<string, { android: ReturnType<typeof androidNotificationFor>; audience: PushAudience; tokens: string[] }>();

    for (const uid of allowedUsers) {
      const audience: PushAudience = userIds.includes(uid) ? 'direct' : 'admin';
      const snap = await db.collection('users').doc(uid).collection('devices').get();
      snap.forEach((d) => {
        const data = d.data();
        const t = data?.fcmToken;
        if (typeof t === 'string' && t) {
          tokenToDevice.set(t, { uid, deviceId: d.id });
          const android = androidNotificationFor(event, data?.alertChannel, audience);
          const key = `${android.channelId}|${audience}`;
          const group = groups.get(key) ?? { android, audience, tokens: [] };
          group.tokens.push(t);
          groups.set(key, group);
        }
      });
    }

    const tokenCount = [...groups.values()].reduce((n, g) => n + g.tokens.length, 0);
    console.log(`[push-fcm] found ${tokenCount} device tokens for ${allowedUsers.length} users`);
    if (tokenCount === 0) return;

    const dataPayload: Record<string, string> = {};
    if (conversationId) dataPayload.conversationId = conversationId;
    if (link) dataPayload.link = link;
    if (event) dataPayload.event = event;

    const messaging = getMessaging();
    const cleanups: Promise<unknown>[] = [];
    for (const { android, audience, tokens } of groups.values()) {
      // `audience` lets the foreground app decide whether to play the loud sound itself (no system
      // notification is shown while the app is open) — see src/lib/native/push.ts.
      const result = await messaging.sendEachForMulticast({
        tokens,
        notification: { title, body },
        data: { ...dataPayload, audience },
        android: { priority: 'high', notification: android },
      });

      result.responses.forEach((r, i) => {
        if (!r.success && r.error) {
          console.log(`[push-fcm] token[${i}] failed: ${r.error.code}`);
          const code = r.error.code;
          if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') {
            const dev = tokenToDevice.get(tokens[i]);
            if (dev) {
              cleanups.push(db.collection('users').doc(dev.uid).collection('devices').doc(dev.deviceId).delete());
            }
          }
        } else if (r.success) {
          console.log(`[push-fcm] token[${i}] sent OK (${android.channelId}): ${r.messageId}`);
        }
      });
    }
    if (cleanups.length) await Promise.allSettled(cleanups);
  } catch (err) {
    console.error('[push-fcm] error', err);
  }
}
