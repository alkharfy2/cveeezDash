import { NextRequest, NextResponse } from 'next/server';
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { requireOperator } from "@/lib/api-auth";

function getDb() {
  if (getApps().length > 0) return getFirestore(getApps()[0]);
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

const COLLECTION = 'sales_whatsapp_conversations';

// PATCH /api/whatsapp/conversations-sales — mark read, assign, toggle AI, update tags, etc.
export async function PATCH(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
    const body = await request.json();
    const { conversationId, action } = body;

    if (!conversationId || !action) {
      return NextResponse.json({ error: 'conversationId و action مطلوبان' }, { status: 400 });
    }

    const db = getDb();
    const convRef = db.collection(COLLECTION).doc(conversationId);

    switch (action) {
      case 'markRead':
        await convRef.update({ unreadCount: 0, updatedAt: Timestamp.now() });
        break;

      case 'assign': {
        const { moderatorId, moderatorName } = body;
        if (!moderatorId || !moderatorName) {
          return NextResponse.json({ error: 'moderatorId و moderatorName مطلوبان' }, { status: 400 });
        }
        await convRef.update({
          assignedModeratorId: moderatorId,
          assignedModeratorName: moderatorName,
          updatedAt: Timestamp.now(),
        });
        break;
      }

      case 'toggleAiPause': {
        const paused = body.paused === true;
        await convRef.update({ aiPaused: paused, updatedAt: Timestamp.now() });
        break;
      }

      case 'updateTags': {
        const { tags } = body;
        if (!Array.isArray(tags)) {
          return NextResponse.json({ error: 'tags must be array' }, { status: 400 });
        }
        await convRef.update({ tags, updatedAt: Timestamp.now() });
        break;
      }

      case 'updateStatus': {
        const { status } = body;
        if (!status) {
          return NextResponse.json({ error: 'status مطلوب' }, { status: 400 });
        }
        await convRef.update({ status, updatedAt: Timestamp.now() });
        break;
      }

      case 'addNote': {
        const { note, userId, userName } = body;
        if (!note || !userId) {
          return NextResponse.json({ error: 'note و userId مطلوبان' }, { status: 400 });
        }
        const noteData = {
          text: note,
          createdBy: userId,
          createdByName: userName || '',
          createdAt: Timestamp.now(),
        };
        await convRef.update({
          notes: FieldValue.arrayUnion(noteData),
          updatedAt: Timestamp.now(),
        });
        break;
      }

      case 'transfer': {
        const { moderatorId, moderatorName, transferNote, transferredBy } = body;
        if (!moderatorId || !moderatorName) {
          return NextResponse.json({ error: 'moderatorId و moderatorName مطلوبان' }, { status: 400 });
        }
        await convRef.update({
          assignedModeratorId: moderatorId,
          assignedModeratorName: moderatorName,
          updatedAt: Timestamp.now(),
        });
        if (transferNote) {
          await db.collection(`${COLLECTION}/${conversationId}/notes`).add({
            text: `🔄 تم التحويل بواسطة ${transferredBy || 'خدمة العملاء'}: ${transferNote}`,
            createdBy: 'system',
            createdByName: 'نظام',
            createdAt: Timestamp.now(),
            isPinned: false,
          });
        }
        break;
      }

      default:
        return NextResponse.json({ error: `action غير معروف: ${action}` }, { status: 400 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Sales conversations PATCH error:', error);
    const message = error instanceof Error ? error.message : 'خطأ غير معروف';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
