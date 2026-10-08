import { assignmentLogFields } from '@/lib/whatsapp/assignment-log';
import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getDb, Timestamp } from '@/lib/whatsapp/db';

const CONV_COLLECTION = 'messenger_conversations';

// PATCH /api/messenger/conversations — markRead / status / tags / assign / AI pause.
// Messenger has no phone number, so the phone-based CAPI + feedback flows of the
// WhatsApp route are intentionally omitted. All writes go through the Admin SDK.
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
    const ref = db.collection(CONV_COLLECTION).doc(conversationId);
    const now = Timestamp.now();

    switch (action) {
      case 'markRead':
        await ref.set({ unreadCount: 0, updatedAt: now }, { merge: true });
        break;

      case 'updateStatus': {
        const { status } = body;
        if (!['active', 'waiting', 'resolved'].includes(status)) {
          return NextResponse.json({ error: 'Invalid status' }, { status: 400 });
        }
        await ref.set({ status, updatedAt: now }, { merge: true });
        break;
      }

      case 'updateTags': {
        const { tags } = body;
        if (!Array.isArray(tags)) {
          return NextResponse.json({ error: 'tags must be array' }, { status: 400 });
        }
        await ref.set({ tags, updatedAt: now }, { merge: true });
        break;
      }

      case 'assign': {
        const { moderatorId, moderatorName } = body;
        if (!moderatorId || !moderatorName) {
          return NextResponse.json({ error: 'moderatorId و moderatorName مطلوبان' }, { status: 400 });
        }
        await ref.set(
          { ...assignmentLogFields(moderatorId, 'manual', op.uid), assignedModerator: moderatorId, assignedModeratorName: moderatorName, updatedAt: now },
          { merge: true }
        );
        break;
      }

      case 'toggleAiPause': {
        const paused = body.paused === true;
        await ref.set({ aiPaused: paused, updatedAt: now }, { merge: true });
        break;
      }

      default:
        return NextResponse.json({ error: `إجراء غير مدعوم على ماسنجر: ${action}` }, { status: 400 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Messenger conversation update error:', error);
    return NextResponse.json({ error: 'فشل في تحديث المحادثة' }, { status: 500 });
  }
}
