import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { requireOperator } from '@/lib/api-auth';

function getDb() {
  const apps = getApps();
  if (apps.length > 0) return getFirestore(apps[0]);

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (serviceAccountJson) {
    const sa = JSON.parse(serviceAccountJson);
    const app = initializeApp({ credential: cert(sa) });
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

// DELETE /api/whatsapp/delete-conversation — Delete a conversation and its messages
export async function DELETE(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const { conversationId, channel } = await request.json();

    if (!conversationId) {
      return NextResponse.json({ error: 'conversationId مطلوب' }, { status: 400 });
    }

    const db = getDb();
    const isSales = channel === 'promptmaster';
    const convsCollection = isSales ? 'sales_whatsapp_conversations' : 'whatsapp_conversations';
    const msgsCollection = isSales ? 'sales_whatsapp_messages' : 'whatsapp_messages';

    // Delete all messages for this conversation
    const msgsSnapshot = await db
      .collection(msgsCollection)
      .where('conversationId', '==', conversationId)
      .get();

    const batch = db.batch();
    let deletedMessages = 0;

    msgsSnapshot.docs.forEach((doc) => {
      batch.delete(doc.ref);
      deletedMessages++;
    });

    // Delete the conversation document
    const convRef = db.collection(convsCollection).doc(conversationId);
    batch.delete(convRef);

    await batch.commit();

    return NextResponse.json({
      success: true,
      deletedMessages,
      conversationId,
    });
  } catch (error) {
    console.error('Delete conversation error:', error);
    const message = error instanceof Error ? error.message : 'خطأ غير معروف';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
