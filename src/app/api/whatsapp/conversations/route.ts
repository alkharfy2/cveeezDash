import { NextRequest, NextResponse } from 'next/server';
import { getConversations, markConversationRead, assignModerator, setConversationAiPaused, updateConversationTags, updateConversationStatus, addConversationNote, getConversation } from '@/lib/whatsapp-firestore';
import { sendPurchaseEvent } from '@/lib/facebook-conversions';

// GET /api/whatsapp/conversations — fetch conversation list
export async function GET() {
  try {
    const conversations = await getConversations({ limit: 100 });
    return NextResponse.json({ conversations });
  } catch (error) {
    console.error('Error fetching conversations:', error);
    return NextResponse.json({ error: 'فشل في تحميل المحادثات' }, { status: 500 });
  }
}

// PATCH /api/whatsapp/conversations — mark read or assign moderator
export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json();
    const { conversationId, action, moderatorId, moderatorName } = body;

    if (!conversationId || !action) {
      return NextResponse.json({ error: 'conversationId و action مطلوبان' }, { status: 400 });
    }

    switch (action) {
      case 'markRead':
        await markConversationRead(conversationId);
        break;
      case 'assign':
        if (!moderatorId || !moderatorName) {
          return NextResponse.json({ error: 'moderatorId و moderatorName مطلوبان' }, { status: 400 });
        }
        await assignModerator(conversationId, moderatorId, moderatorName);
        break;
      case 'toggleAiPause': {
        const paused = body.paused === true;
        await setConversationAiPaused(conversationId, paused);
        break;
      }
      case 'updateTags': {
        const { tags } = body;
        if (!Array.isArray(tags)) {
          return NextResponse.json({ error: 'tags must be array' }, { status: 400 });
        }

        // Get current conversation to check old tags + phone
        const conversation = await getConversation(conversationId);
        const oldTags: string[] = conversation?.tags || [];

        // Save tags (always, even if CAPI fails)
        await updateConversationTags(conversationId, tags);

        // If "purchased" is newly added, send Purchase event to Facebook
        let capiSent: boolean | null = null;
        const isPurchasedNew = tags.includes('purchased') && !oldTags.includes('purchased');

        if (isPurchasedNew && conversation?.clientPhone) {
          const capiResult = await sendPurchaseEvent({
            phone: conversation.clientPhone,
            ctwaClid: conversation.ctwaClid,
          });
          capiSent = capiResult.success;
        }

        return NextResponse.json({ success: true, capiSent });
      }
      case 'updateStatus': {
        const { status } = body;
        if (!['active', 'waiting', 'resolved'].includes(status)) {
          return NextResponse.json({ error: 'Invalid status' }, { status: 400 });
        }
        await updateConversationStatus(conversationId, status);
        break;
      }
      case 'transfer': {
        if (!moderatorId || !moderatorName) {
          return NextResponse.json({ error: 'moderatorId و moderatorName مطلوبان' }, { status: 400 });
        }
        await assignModerator(conversationId, moderatorId, moderatorName);
        const { transferNote, transferredBy } = body;
        if (transferNote) {
          await addConversationNote(
            conversationId,
            `🔄 تم التحويل بواسطة ${transferredBy || 'مودريتور'}: ${transferNote}`,
            'system',
            'نظام'
          );
        }
        break;
      }
      default:
        return NextResponse.json({ error: `إجراء غير معروف: ${action}` }, { status: 400 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error updating conversation:', error);
    return NextResponse.json({ error: 'فشل في تحديث المحادثة' }, { status: 500 });
  }
}
