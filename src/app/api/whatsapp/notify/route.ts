import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert, App } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';

let adminApp: App | undefined;

function getAdmin() {
  if (adminApp) return adminApp;
  if (getApps().length > 0) {
    adminApp = getApps()[0];
    return adminApp;
  }

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (serviceAccountJson) {
    const serviceAccount = JSON.parse(serviceAccountJson);
    adminApp = initializeApp({ credential: cert(serviceAccount) });
    return adminApp;
  }

  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY;
  if (!projectId || !clientEmail || !privateKey) {
    throw new Error('Firebase Admin credentials not configured');
  }
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');

  adminApp = initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) });
  return adminApp;
}

interface NotifyBody {
  userIds: string[];
  title: string;
  body: string;
  conversationId?: string;
}

export async function POST(req: NextRequest) {
  try {
    const auth = req.headers.get('x-internal-auth');
    if (!auth || auth !== (process.env.INTERNAL_API_SECRET || '').trim()) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    }

    const { userIds, title, body, conversationId } = (await req.json()) as NotifyBody;
    if (!Array.isArray(userIds) || userIds.length === 0) {
      return NextResponse.json({ sent: 0 });
    }

    const app = getAdmin();
    const db = getFirestore(app);

    const tokens: string[] = [];
    for (const uid of userIds) {
      const snap = await db.collection('users').doc(uid).collection('devices').get();
      snap.forEach((d) => {
        const t = d.data()?.fcmToken;
        if (typeof t === 'string' && t) tokens.push(t);
      });
    }

    if (tokens.length === 0) return NextResponse.json({ sent: 0 });

    const messaging = getMessaging(app);
    const result = await messaging.sendEachForMulticast({
      tokens,
      notification: { title, body },
      data: conversationId ? { conversationId } : undefined,
      android: {
        priority: 'high',
        notification: { channelId: 'whatsapp_messages', sound: 'default' },
      },
    });

    const invalidTokens: string[] = [];
    result.responses.forEach((r, i) => {
      if (!r.success && r.error) {
        const code = r.error.code;
        if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') {
          invalidTokens.push(tokens[i]);
        }
      }
    });

    if (invalidTokens.length > 0) {
      for (const uid of userIds) {
        const snap = await db.collection('users').doc(uid).collection('devices').get();
        const batch = db.batch();
        let removed = 0;
        snap.forEach((d) => {
          if (invalidTokens.includes(d.data()?.fcmToken)) {
            batch.delete(d.ref);
            removed++;
          }
        });
        if (removed > 0) await batch.commit();
      }
    }

    return NextResponse.json({ sent: result.successCount, failed: result.failureCount, cleaned: invalidTokens.length });
  } catch (err) {
    console.error('[notify] error', err);
    return NextResponse.json({ error: 'internal error' }, { status: 500 });
  }
}
