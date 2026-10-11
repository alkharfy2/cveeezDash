import { can } from '@/lib/access/capabilities';
import { assignConversation } from '@/lib/whatsapp/assign';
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
        const result = await (async () => {
          const assignmentDb = db;
          const assignmentParams: import('@/lib/whatsapp/assign').AssignmentParams = { collection: CONV_COLLECTION, conversationId, to: moderatorId, name: moderatorName, reason: 'manual', by: op.uid, transferLock: can(op.access ?? op, 'inbox.unlockOwnership') };
          return assignmentDb.runTransaction(async tx => {
            const assignmentRef = assignmentDb.collection(assignmentParams.collection).doc(assignmentParams.conversationId);
            const currentSnap = await tx.get(assignmentRef);
            const callerPatch: Record<string, unknown> = { updatedAt: now };
            const { assignedModerator, assignedModeratorName, assignedToAi, assignmentLog, ...facts } = callerPatch;
            const result = await assignConversation(assignmentDb, { ...assignmentParams, transaction: tx });
            if (currentSnap.exists) tx.update(assignmentRef, {
              ...facts,
              ...(result.changed ? result.ownershipFields : {}),
              ...(result.changed && assignmentParams.transferLock && currentSnap.data()?.ownerLocked === true ? {
                ownerModerator: moderatorId, ownerModeratorName: moderatorName,
                ownerLockedAt: now, ownerLockedReason: 'transfer',
              } : {}),
            });
            return result;
          });
        })();
        if (!result.changed) return NextResponse.json({ error: result.reason }, { status: 409 });
        break;
      }

      case 'toggleAiPause': {
        const paused = body.paused === true;
        await ref.set({ aiPaused: paused, updatedAt: now }, { merge: true });
        break;
      }

      case 'setStage': {
        // «التصنيف» — same writer as every channel. No phone on Messenger, so no Lead event here.
        const { setConversationStage } = await import('@/lib/whatsapp/stage-write');
        try {
          return NextResponse.json({ success: true, ...(await setConversationStage(db, CONV_COLLECTION, String(conversationId), body, op)) });
        } catch (e) {
          if (e instanceof RangeError) return NextResponse.json({ error: e.message }, { status: 400 });
          throw e;
        }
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
