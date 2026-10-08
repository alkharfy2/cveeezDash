import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

function getAdmin() {
  if (getApps().length > 0) return getApps()[0];
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) return initializeApp({ credential: cert(JSON.parse(json)) });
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

interface RatingBody {
  messageId: string;
  conversationId: string;
  rating: 'up' | 'down';
  reason?: string;
  aiReply: string;
  triggerMessage?: string;
}

/** Records a thumb up/down rating for an AI reply. Negative ones become "avoid" examples. */
export async function POST(req: NextRequest) {
  try {
    const authHeader = req.headers.get('authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

    const app = getAdmin();
    const decoded = await getAuth(app).verifyIdToken(token);
    if (!decoded?.uid) return NextResponse.json({ error: 'invalid_token' }, { status: 401 });

    const { messageId, conversationId, rating, reason, aiReply, triggerMessage } = (await req.json()) as RatingBody;
    if (!messageId || !rating || !aiReply) {
      return NextResponse.json({ error: 'missing_fields' }, { status: 400 });
    }

    const db = getFirestore(app);

    // Save rating
    await db.collection('ai_message_ratings').doc(messageId).set({
      messageId,
      conversationId,
      rating,
      reason: reason || null,
      ratedBy: decoded.uid,
      aiReply,
      triggerMessage: triggerMessage || null,
      createdAt: Timestamp.now(),
    }, { merge: true });

    // For thumbs-down, store as a negative example to teach AI what to avoid
    if (rating === 'down') {
      await db.collection('negative_examples').add({
        clientMessage: triggerMessage || '',
        badReply: aiReply,
        reason: reason || 'منخفض الجودة',
        createdAt: Timestamp.now(),
      });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[ai-rating] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
