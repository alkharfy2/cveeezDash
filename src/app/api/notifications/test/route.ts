import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { androidNotificationFor, URGENT_CHANNEL_ID } from '@/lib/push-channel';

function getAdmin() {
  if (getApps().length > 0) return getApps()[0];
  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (serviceAccountJson) {
    return initializeApp({ credential: cert(JSON.parse(serviceAccountJson)) });
  }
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

// GET — diagnostic: show device tokens for the current user
export async function GET(req: NextRequest) {
  try {
    const authHeader = req.headers.get('authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

    const app = getAdmin();
    const decoded = await getAuth(app).verifyIdToken(token);
    const uid = decoded.uid;

    const db = getFirestore(app);

    // Get devices for this user
    const devicesSnap = await db.collection('users').doc(uid).collection('devices').get();
    const devices: { id: string; fcmToken: string; platform: string; updatedAt: unknown }[] = [];
    devicesSnap.forEach((d) => {
      devices.push({ id: d.id, ...d.data() } as never);
    });

    // Get prefs
    const prefsDoc = await db.collection('users').doc(uid).collection('prefs').doc('notifications').get();
    const prefs = prefsDoc.exists ? prefsDoc.data() : null;

    // (Removed: admin-user enumeration leaked every admin's identity + device count
    // to any authenticated caller. This diagnostic only needs the caller's own devices.)

    return NextResponse.json({
      uid,
      deviceCount: devices.length,
      devices: devices.map((d) => ({ id: d.id, platform: d.platform, tokenTail: d.fcmToken?.slice(-10) })),
      prefs,
    });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

// POST — send test push to the current user
export async function POST(req: NextRequest) {
  try {
    const authHeader = req.headers.get('authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

    const app = getAdmin();
    const decoded = await getAuth(app).verifyIdToken(token);
    const uid = decoded.uid;
    const db = getFirestore(app);

    // Get FCM tokens for this user
    const devicesSnap = await db.collection('users').doc(uid).collection('devices').get();
    const devices: { token: string; alertChannel: unknown }[] = [];
    devicesSnap.forEach((d) => {
      const t = d.data()?.fcmToken;
      if (typeof t === 'string' && t) devices.push({ token: t, alertChannel: d.data()?.alertChannel });
    });

    if (devices.length === 0) {
      return NextResponse.json({ error: 'no_tokens', message: 'لا يوجد توكن مسجّل لهذا المستخدم', uid }, { status: 404 });
    }

    // Sent as a WhatsApp event on purpose: the test must exercise the same (loud) channel a real
    // customer message uses — otherwise a green test says nothing about the alert you actually hear.
    const messaging = getMessaging(app);
    const sent = await Promise.all(devices.map(async (dev) => {
      const r = await messaging.sendEachForMulticast({
        tokens: [dev.token],
        notification: { title: '🔔 اختبار الإشعارات', body: 'إذا وصلك هذا الإشعار فكل شيء يعمل بشكل صحيح ✅' },
        data: { event: 'whatsapp_message' },
        android: { priority: 'high', notification: androidNotificationFor('whatsapp_message', dev.alertChannel) },
      });
      return { token: dev.token, loud: dev.alertChannel === URGENT_CHANNEL_ID, response: r.responses[0] };
    }));
    const successCount = sent.filter((s) => s.response.success).length;

    return NextResponse.json({
      success: true,
      tokenCount: devices.length,
      successCount,
      failureCount: devices.length - successCount,
      loudDevices: sent.filter((s) => s.loud).length,
      responses: sent.map((s) => ({
        token: s.token.slice(-10),
        success: s.response.success,
        loud: s.loud,
        error: s.response.error?.code,
      })),
    });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
