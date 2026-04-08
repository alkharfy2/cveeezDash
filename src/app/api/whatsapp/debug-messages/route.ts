import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

function getDb() {
  const apps = getApps();
  if (apps.length > 0) return getFirestore(apps[0]);
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (sa) {
    const app = initializeApp({ credential: cert(JSON.parse(sa)) });
    return getFirestore(app);
  }
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  const app = initializeApp({ credential: cert({ projectId: projectId!, clientEmail: clientEmail!, privateKey }) });
  return getFirestore(app);
}

export async function GET(request: NextRequest) {
  const conversationId = request.nextUrl.searchParams.get('cid');
  if (!conversationId) return NextResponse.json({ error: 'cid required' }, { status: 400 });

  const db = getDb();
  const snap = await db.collection('whatsapp_messages')
    .where('conversationId', '==', conversationId)
    .orderBy('timestamp', 'desc')
    .limit(5)
    .get();

  const messages = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  return NextResponse.json({ messages });
}
