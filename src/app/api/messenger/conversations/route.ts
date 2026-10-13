import { can } from '@/lib/access/capabilities';
import { handleManualAssignment } from '@/lib/whatsapp/manual-assignment';
import { assignModerator, addConversationNote } from '@/lib/whatsapp-firestore';
import { notesCollection } from '@/lib/inbox/notes-config';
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

      case 'assign':
      case 'transfer': {
        // Same rules as WhatsApp to the letter (src/lib/whatsapp/manual-assignment.ts): a moderator
        // may only take a thread for themself, moving it to someone else is for management, and
        // a transfer leaves a «🔄 تحويل من … إلى …» note. The transfer dialog sends 'transfer',
        // which this route used to reject — Messenger transfers silently did nothing.
        const { getFirestore } = await import('firebase-admin/firestore');
        // Notes of a Messenger thread live where «ملاحظات داخلية» reads them (notes-config.ts),
        // not under messenger_conversations — else the «🔄 تحويل» note was written but never shown.
        return await handleManualAssignment(body, op, CONV_COLLECTION, {
          db: getFirestore,
          assignModerator,
          addConversationNote: (id, text, by, byName) => addConversationNote(id, text, by, byName, notesCollection('messenger')),
        });
      }

      case 'unlockOwnership': {
        // فك الحصرية (للإدارة بس) — نفس روت الواتساب بالحرف، لأن الماسنجر بقى عليه ملكية.
        if (!can(op.access ?? op, 'inbox.unlockOwnership')) {
          return NextResponse.json({ error: 'فك الحصرية للإدارة فقط' }, { status: 403 });
        }
        const snap = await ref.get();
        if (!snap.exists) {
          return NextResponse.json({ error: 'المحادثة غير موجودة' }, { status: 404 });
        }
        const prevOwnerName = (snap.data()?.ownerModeratorName as string | undefined) || 'صاحبها';
        await ref.update({
          ownerLocked: false,
          ownerUnlockedAt: now,
          ownerUnlockedBy: op.uid,
          ownerUnlockedByName: op.name || null,
          // بتفتح للتغطية فوراً — العميل مستني دلوقتي.
          needsCoverage: true,
          coverageSince: now,
          updatedAt: now,
        });
        await addConversationNote(
          conversationId,
          `🔓 الإدارة فكّت حصرية المحادثة (كانت مقفولة على ${prevOwnerName}) — بقت متاحة لكل اللي على الشيفت`,
          'system',
          'نظام',
          notesCollection('messenger'),
        );
        return NextResponse.json({ success: true, unlocked: true });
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
