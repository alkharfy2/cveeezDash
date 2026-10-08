import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert, App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { sendPushToUsers } from '@/lib/push-fcm';
import type { NotificationEvent } from '@/lib/notification-prefs';

let adminApp: App | undefined;

function getAdmin() {
  if (adminApp) return adminApp;
  if (getApps().length > 0) {
    adminApp = getApps()[0];
    return adminApp;
  }
  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (serviceAccountJson) {
    adminApp = initializeApp({ credential: cert(JSON.parse(serviceAccountJson)) });
    return adminApp;
  }
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY;
  if (!projectId || !clientEmail || !privateKey) throw new Error('Firebase Admin not configured');
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  adminApp = initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) });
  return adminApp;
}

interface PushBody {
  userIds?: string[];
  includeAdmins?: boolean;
  title: string;
  body: string;
  event: NotificationEvent;
  link?: string;
}

export async function POST(req: NextRequest) {
  try {
    const authHeader = req.headers.get('authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    }

    const app = getAdmin();
    const decoded = await getAuth(app).verifyIdToken(token);
    if (!decoded?.uid) {
      return NextResponse.json({ error: 'invalid token' }, { status: 401 });
    }

    const { userIds = [], includeAdmins = false, title, body, event, link } = (await req.json()) as PushBody;

    if (!title || !body || !event) {
      return NextResponse.json({ error: 'missing fields' }, { status: 400 });
    }

    await sendPushToUsers({
      userIds,
      title,
      body,
      event,
      link,
      includeAdmins,
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[push] error', err);
    return NextResponse.json({ error: 'internal error' }, { status: 500 });
  }
}
