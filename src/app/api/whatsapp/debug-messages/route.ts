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
  try {
    const conversationId = request.nextUrl.searchParams.get('cid');
    if (!conversationId) return NextResponse.json({ error: 'cid required' }, { status: 400 });

    const db = getDb();
    // Simple query without ordering to avoid index issues
    const snap = await db.collection('whatsapp_messages')
      .where('conversationId', '==', conversationId)
      .limit(10)
      .get();

    const messages = snap.docs.map(d => {
      const data = d.data();
      return {
        id: d.id,
        type: data.type,
        status: data.status,
        direction: data.direction,
        metadata: data.metadata,
        content: data.content,
        templateName: data.content?.templateName,
      };
    });
    return NextResponse.json({ count: messages.length, messages });
  } catch (error) {
    console.error('Debug messages error:', error);
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
