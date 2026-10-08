import { NextRequest, NextResponse } from 'next/server';
import { requireOperatorOrSecret } from "@/lib/api-auth";
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

function getDb() {
  if (getApps().length > 0) return getFirestore(getApps()[0]);
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (sa) {
    const cred = JSON.parse(sa);
    const app = initializeApp({ credential: cert(cred) });
    return getFirestore(app);
  }
  throw new Error('Firebase Admin credentials not configured');
}

// GET — List scheduled messages
export async function GET(request: NextRequest) {
  try {
    const op = await requireOperatorOrSecret(request);
    if (op instanceof NextResponse) return op;
    const db = getDb();
    const conversationId = request.nextUrl.searchParams.get('conversationId');

    let q = db.collection('scheduled_messages')
      .where('status', '==', 'pending')
      .orderBy('scheduledAt', 'asc')
      .limit(50);

    if (conversationId) {
      q = db.collection('scheduled_messages')
        .where('conversationId', '==', conversationId)
        .where('status', '==', 'pending')
        .orderBy('scheduledAt', 'asc')
        .limit(50);
    }

    const snap = await q.get();
    const messages = snap.docs.map(doc => ({
      id: doc.id,
      ...doc.data(),
      scheduledAt: doc.data().scheduledAt?.toMillis?.() || 0,
      createdAt: doc.data().createdAt?.toMillis?.() || 0,
    }));

    return NextResponse.json({ messages });
  } catch (error) {
    console.error('Scheduled messages GET error:', error);
    return NextResponse.json({ error: 'فشل في جلب الرسائل المجدولة' }, { status: 500 });
  }
}

// POST — Create a scheduled message
export async function POST(request: NextRequest) {
  try {
    const op = await requireOperatorOrSecret(request);
    if (op instanceof NextResponse) return op;
    const db = getDb();
    const body = await request.json();
    const { conversationId, to, type, content, scheduledAt, createdBy } = body;

    if (!conversationId || !to || !type || !content || !scheduledAt || !createdBy) {
      return NextResponse.json({ error: 'جميع الحقول مطلوبة' }, { status: 400 });
    }

    // Validate phone
    const phone = to.replace(/\D/g, '');
    if (!/^\d{10,15}$/.test(phone)) {
      return NextResponse.json({ error: 'رقم الهاتف غير صالح' }, { status: 400 });
    }

    // Validate scheduledAt (must be at least 5 minutes in the future)
    const schedMs = typeof scheduledAt === 'number' ? scheduledAt : new Date(scheduledAt).getTime();
    if (schedMs <= Date.now() + 5 * 60 * 1000) {
      return NextResponse.json({ error: 'وقت الجدولة يجب أن يكون بعد 5 دقائق على الأقل' }, { status: 400 });
    }

    const now = Timestamp.now();
    const docRef = await db.collection('scheduled_messages').add({
      conversationId,
      to: phone,
      type,
      content,
      scheduledAt: Timestamp.fromMillis(schedMs),
      status: 'pending',
      createdBy,
      createdAt: now,
    });

    return NextResponse.json({ id: docRef.id, success: true });
  } catch (error) {
    console.error('Scheduled messages POST error:', error);
    return NextResponse.json({ error: 'فشل في إنشاء الرسالة المجدولة' }, { status: 500 });
  }
}

// DELETE — Cancel a scheduled message
export async function DELETE(request: NextRequest) {
  try {
    const op = await requireOperatorOrSecret(request);
    if (op instanceof NextResponse) return op;
    const db = getDb();
    const body = await request.json();
    const { messageId } = body;

    if (!messageId) {
      return NextResponse.json({ error: 'messageId مطلوب' }, { status: 400 });
    }

    const docRef = db.collection('scheduled_messages').doc(messageId);
    const snap = await docRef.get();
    if (!snap.exists) {
      return NextResponse.json({ error: 'الرسالة غير موجودة' }, { status: 404 });
    }

    const data = snap.data()!;
    if (data.status !== 'pending') {
      return NextResponse.json({ error: 'لا يمكن إلغاء رسالة تم إرسالها بالفعل' }, { status: 400 });
    }

    await docRef.update({ status: 'cancelled' });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Scheduled messages DELETE error:', error);
    return NextResponse.json({ error: 'فشل في إلغاء الرسالة' }, { status: 500 });
  }
}
