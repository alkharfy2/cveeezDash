import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';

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

    // Get admin users and their devices
    const adminSnap = await db.collection('users').where('role', '==', 'admin').get();
    const adminInfo: { uid: string; name: string; deviceCount: number }[] = [];
    for (const adminDoc of adminSnap.docs) {
      const adminUid = (adminDoc.data()?.uid as string) || adminDoc.id;
      const adminDevices = await db.collection('users').doc(adminUid).collection('devices').get();
      adminInfo.push({ uid: adminUid, name: adminDoc.data()?.name || '', deviceCount: adminDevices.size });
    }

    return NextResponse.json({
      uid,
      deviceCount: devices.length,
      devices: devices.map((d) => ({ id: d.id, platform: d.platform, tokenTail: d.fcmToken?.slice(-10) })),
      prefs,
      admins: adminInfo,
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
    const tokens: string[] = [];
    devicesSnap.forEach((d) => {
      const t = d.data()?.fcmToken;
      if (typeof t === 'string' && t) tokens.push(t);
    });

    if (tokens.length === 0) {
      return NextResponse.json({ error: 'no_tokens', message: 'لا يوجد توكن مسجّل لهذا المستخدم', uid }, { status: 404 });
    }

    const messaging = getMessaging(app);
    const result = await messaging.sendEachForMulticast({
      tokens,
      notification: { title: '🔔 اختبار الإشعارات', body: 'إذا وصلك هذا الإشعار فكل شيء يعمل بشكل صحيح ✅' },
      android: {
        priority: 'high',
        notification: { channelId: 'whatsapp_messages', sound: 'default' },
      },
    });

    return NextResponse.json({
      success: true,
      tokenCount: tokens.length,
      successCount: result.successCount,
      failureCount: result.failureCount,
      responses: result.responses.map((r, i) => ({
        token: tokens[i].slice(-10),
        success: r.success,
        error: r.error?.code,
      })),
    });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
