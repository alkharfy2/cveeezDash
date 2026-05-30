import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from "@/lib/api-auth";
import { getConversations, markConversationRead, assignModerator, setConversationAiPaused, updateConversationTags, updateConversationStatus, addConversationNote, getConversation, getClientForConversation, sendFeedbackRequest } from '@/lib/whatsapp-firestore';
import { sendPurchaseEvent, sendLeadEvent } from '@/lib/facebook-conversions';

// GET /api/whatsapp/conversations — fetch conversation list
export async function GET(request: Request) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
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
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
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

        let capiSent: boolean | null = null;
        let capiEvent: string | null = null;
        let capiError: string | undefined;
        let feedbackSent = false;
        let feedbackReason: string | undefined;

        const isPurchasedNew = tags.includes('purchased') && !oldTags.includes('purchased');
        const isCompletedNew = tags.includes('completed') && !oldTags.includes('completed');
        const isCompletedRemoved = !tags.includes('completed') && oldTags.includes('completed');

        // Reset feedbackSent when removing "completed" tag (allows re-send when re-added)
        if (isCompletedRemoved) {
          const { getFirestore } = await import('firebase-admin/firestore');
          const db = getFirestore();
          await db.collection('whatsapp_conversations').doc(conversationId).update({ feedbackSent: false });
        }

        if (isCompletedNew && conversation?.clientPhone) {
          // "completed" → Send full Purchase event with all client data
          capiEvent = 'Purchase';
          const clientData = await getClientForConversation(conversationId);
          const client = clientData?.client as Record<string, unknown> | null;

          // Split name into first/last
          const fullName = (client?.name as string) || '';
          const nameParts = fullName.trim().split(/\s+/);
          const firstName = nameParts[0] || undefined;
          const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : undefined;

          // Meta flags "0% valid prices" when Purchase value=0. Use the REAL sale
          // amount from the `sales` collection (finalAmount) instead of the often-empty
          // client.totalSpent. No composite index needed (sort the few rows in memory).
          let purchaseValue = (client?.totalSpent as number) || 0;
          try {
            const { getFirestore: getFsSale } = await import('firebase-admin/firestore');
            const salesSnap = await getFsSale().collection('sales').where('conversationId', '==', conversationId).get();
            const sales = salesSnap.docs
              .map(d => d.data() as { finalAmount?: number; createdAt?: { seconds?: number } })
              .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
            const latestAmount = sales.find(s => typeof s.finalAmount === 'number' && (s.finalAmount as number) > 0)?.finalAmount;
            if (typeof latestAmount === 'number' && latestAmount > 0) purchaseValue = latestAmount;
          } catch { /* fall back to totalSpent */ }

          const capiResult = await sendPurchaseEvent({
            phone: conversation.clientPhone,
            ctwaClid: conversation.ctwaClid,
            value: purchaseValue,
            email: (client?.email as string) || undefined,
            firstName,
            lastName,
            externalId: (client?.id as string) || undefined,
            birthYear: (client?.birthYear as number) || undefined,
          });
          capiSent = capiResult.success;
          if (!capiResult.success && capiResult.messages?.length) {
            capiError = capiResult.messages.join('; ');
          }

          // Send feedback request to client automatically
          try {
            const feedbackResult = await sendFeedbackRequest(conversationId);
            feedbackSent = feedbackResult.sent;
            feedbackReason = feedbackResult.reason;
            console.log(`Feedback result for ${conversationId}: sent=${feedbackResult.sent}, method=${feedbackResult.method}, reason=${feedbackResult.reason || 'ok'}`);
          } catch (feedbackError) {
            console.error('Feedback request error (non-fatal):', feedbackError);
            feedbackReason = 'error';
          }
        } else if (isPurchasedNew && conversation?.clientPhone) {
          // "purchased" → Send Lead event (client is interested/paid)
          capiEvent = 'Lead';
          const clientData = await getClientForConversation(conversationId);
          const clientId = (clientData?.client as Record<string, unknown>)?.id as string | undefined;

          const capiResult = await sendLeadEvent({
            phone: conversation.clientPhone,
            externalId: clientId,
          });
          capiSent = capiResult.success;
          if (!capiResult.success && capiResult.messages?.length) {
            capiError = capiResult.messages.join('; ');
          }
        }

        // Propagate the conversation's ad campaign onto the client + tasks
        // (+ Airtable) so "bought via campaign X" is saved in client details.
        if (isPurchasedNew || isCompletedNew) {
          import('@/lib/whatsapp/campaign-write')
            .then(({ propagateCampaignFromConversation }) => propagateCampaignFromConversation(conversationId))
            .catch(() => {});
        }

        // Track funnel: purchased stage reached
        if (isPurchasedNew) {
          try {
            const { trackFunnelEvent } = await import('@/lib/funnel-tracker');
            await trackFunnelEvent(conversationId, 'purchased');
          } catch { /* non-fatal */ }
        }

        // Auto-extract winning patterns when conversation gets `purchased` tag (RAG learning)
        if (isPurchasedNew) {
          try {
            const { extractWinningPatterns } = await import('@/lib/successful-examples');
            const count = await extractWinningPatterns(conversationId);
            if (count > 0) console.log(`[rag-learning] extracted ${count} winning patterns from ${conversationId}`);
          } catch (extractErr) {
            console.error('Winning pattern extraction (non-fatal):', extractErr);
          }
        }

        return NextResponse.json({ success: true, capiSent, capiEvent, capiError, feedbackSent, feedbackReason });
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
        // Clear AI assignment when transferring to moderator
        const { getFirestore: getFsTrans } = await import('firebase-admin/firestore');
        const dbTrans = getFsTrans();
        await dbTrans.collection('whatsapp_conversations').doc(conversationId).update({
          assignedToAi: false,
        });
        const { transferNote, transferredBy } = body;
        if (transferNote) {
          await addConversationNote(
            conversationId,
            `🔄 تم التحويل بواسطة ${transferredBy || 'خدمة العملاء'}: ${transferNote}`,
            'system',
            'نظام'
          );
        }
        break;
      }
      case 'transferFromAi': {
        // Transfer conversation from AI to a moderator
        const { getFirestore: getFsAi } = await import('firebase-admin/firestore');
        const { Timestamp: TsAi } = await import('firebase-admin/firestore');
        const dbAi = getFsAi();
        await dbAi.collection('whatsapp_conversations').doc(conversationId).update({
          assignedToAi: false,
          assignedModerator: null,
          assignedModeratorName: null,
        });
        // Auto-assign to best available moderator
        const { autoAssignConversation: autoAssignAi } = await import('@/lib/whatsapp-firestore');
        const newMod = await autoAssignAi(conversationId);
        if (newMod && !newMod.isAi) {
          // Send FCM notification
          try {
            await dbAi.collection('notifications').add({
              userId: newMod.id,
              title: '🙋 محادثة محولة من AI',
              message: `تم تحويل محادثة لك من AI`,
              type: 'whatsapp_escalation',
              link: `/dashboard/whatsapp?conversation=${conversationId}`,
              read: false,
              createdAt: TsAi.now(),
            });
          } catch { /* non-fatal */ }
          await addConversationNote(
            conversationId,
            `🤖→👤 تم التحويل من AI إلى ${newMod.name}`,
            'system',
            'نظام'
          );
        }
        return NextResponse.json({ success: true, newModerator: newMod });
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
