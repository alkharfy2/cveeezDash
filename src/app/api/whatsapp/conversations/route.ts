import { handleManualAssignment } from '@/lib/whatsapp/manual-assignment';
import { assignConversation } from '@/lib/whatsapp/assign';
import { assignmentLogFields } from '@/lib/whatsapp/assignment-log';
import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from "@/lib/api-auth";
import { getConversations, markConversationRead, assignModerator, setConversationAiPaused, updateConversationTags, updateConversationStatus, addConversationNote, getConversation, getClientForConversation, sendFeedbackRequest } from '@/lib/whatsapp-firestore';
import { sendLeadEvent } from '@/lib/facebook-conversions';
import { sendConversationPurchase } from '@/lib/whatsapp/purchase-capi';
import { officialLine } from '@/lib/whatsapp/official-line';

/** الأدوار اللي بتقدر تفك حصرية محادثة مقفولة على مودريتور (action: unlockOwnership). */
const MANAGER_ROLES: ReadonlySet<string> = new Set(['admin', 'team_leader', 'moderator_manager']);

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

    // ── الخطين الرسميين بنفس الروت ────────────────────────────────────────────
    // برومبت ماستر كان ليه روت لوحده (`conversations-sales`) بنسخة أضعف: التحويل كان
    // بيكتب `assignedModeratorId` اللي محدش بيقراه، ومن غير حارس الإدارة، ومفيش فك
    // حصرية. دلوقتي الروت ده بيبعت هنا بـ`channel: 'promptmaster'`، وكل إجراء بيشتغل
    // على مجموعة الخط الصح بنفس القواعد بالحرف. الافتراضي سيفيز — مفيش نداء قديم اتغيّر.
    const lineId = body.channel === 'promptmaster' ? 'promptmaster' : 'cveeez';
    const line = officialLine(lineId);
    const col = line.conversations;

    switch (action) {
      case 'markRead':
        await markConversationRead(conversationId, col);
        break;
      case 'assign':
      case 'transfer': {
        const { getFirestore } = await import('firebase-admin/firestore');
        return await handleManualAssignment(body, op, col, { db: getFirestore, assignModerator, addConversationNote });
      }
      case 'toggleAiPause': {
        const paused = body.paused === true;
        await setConversationAiPaused(conversationId, paused, col);
        break;
      }
      case 'updateTags': {
        const { tags } = body;
        if (!Array.isArray(tags)) {
          return NextResponse.json({ error: 'tags must be array' }, { status: 400 });
        }

        // The Purchase/Lead events, feedback request, funnel tracking and RAG learning below
        // are all built on whatsapp_conversations (Cveeez's pixel, CV funnel, CV examples).
        // PromptMaster tags are saved and nothing else fires.
        if (lineId !== 'cveeez') {
          await updateConversationTags(conversationId, tags, col);
          return NextResponse.json({ success: true, capiSent: null, capiEvent: null });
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
          // "completed" → Send ONE enriched, ad-attributed Purchase. Shared helper
          // pulls client data + ctwaClid + the real sale amount, and derives a
          // deterministic event_id (sale_<docId>) so this merges with the manual
          // register-sale Purchase instead of double-counting. value=0 is skipped.
          capiEvent = 'Purchase';
          const capiResult = await sendConversationPurchase(conversationId);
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
        await updateConversationStatus(conversationId, status, col);
        break;
      }
      case 'setStage': {
        // ── تعديل يدوي لمرحلة العميل ────────────────────────────────────────
        // بيكتب `stageOverride` مش `stage`: الاشتقاق (pipeline-stage.ts) بيفضل
        // شغال تحته، والتعديل بيغلبه. لو كتبنا المرحلة مباشرة، عميل اتنقل
        // لـ«يفكر» وبعدين اشترى فعلاً كان هيفضل «يفكر» للأبد ويكدب على معدل
        // التحويل.
        //
        // مجموعة `leads` اتشالت — المحادثة هي السجل. شوف ترويسة pipeline-stage.ts.
        const VALID = ['new', 'in_conversation', 'thinking', 'lost'];
        const stage = String(body.stage || '');
        if (stage === 'sold') {
          // البيع بيتسجّل من «سجّل بيع» عشان يتكتب في `sales` وتتبعت لميتا
          // ويتقفل على البايع. تعليم المرحلة من هنا كان هيخلي رقم البورد يفرق
          // عن رقم المحاسبة.
          return NextResponse.json(
            { error: 'البيع بيتسجّل من نافذة «سجّل بيع» مش من هنا' },
            { status: 400 },
          );
        }
        if (!VALID.includes(stage)) {
          return NextResponse.json({ error: 'bad-stage' }, { status: 400 });
        }
        const { getFirestore: getFsStage, Timestamp: TsStage } = await import('firebase-admin/firestore');
        // `col`, not a hardcoded whatsapp_conversations: a stage change on a PromptMaster thread
        // used to create a phantom Cveeez doc (or, for a phone on both lines, overwrite the
        // Cveeez thread's stage) while the PromptMaster thread itself never changed.
        await getFsStage().collection(col).doc(conversationId).set({
          stageOverride: stage,
          stageOverrideAt: TsStage.now(),
          stageOverrideBy: op.name || op.uid,
          // سبب الخسارة بيتمسح لما المحادثة تخرج من «خسارة» — سبب قديم على
          // عميل رجع بيبقى تضليل مباشر للمودريتور اللي هيفتحه.
          lostReason: stage === 'lost' ? (String(body.lostReason || '') || 'غير محدد') : null,
          updatedAt: TsStage.now(),
        }, { merge: true });
        return NextResponse.json({ success: true, stage });
      }
      case 'unlockOwnership': {
        // ── فك الحصرية (للمدير بس) ─────────────────────────────────────────
        // الحصرية المطلقة معناها إن عميل مشتري بيستنى صاحب محادثته مهما طال
        // الوقت. ده قرار المالك بعد ما اتعرض عليه الخطر صراحة — والزرار ده هو
        // المخرج التشغيلي الوحيد لما الصاحب يمرض أو يسيب الشغل.
        //
        // مقصور على الأدمن/المدير عن قصد: لو المودريتور قدر يفك القفل بنفسه،
        // مكانش القفل هيبقى قفل — أي حد كان هيفك حصرية زميله وياخد عميله.
        if (!MANAGER_ROLES.has(op.role)) {
          return NextResponse.json({ error: 'فك الحصرية للإدارة فقط' }, { status: 403 });
        }
        const { getFirestore: getFsUnlock, Timestamp: TsUnlock } = await import('firebase-admin/firestore');
        const dbUnlock = getFsUnlock();
        const refUnlock = dbUnlock.collection(col).doc(conversationId);
        const snapUnlock = await refUnlock.get();
        if (!snapUnlock.exists) {
          return NextResponse.json({ error: 'المحادثة غير موجودة' }, { status: 404 });
        }
        const prevOwnerName = (snapUnlock.data()?.ownerModeratorName as string | undefined) || 'صاحبها';
        await refUnlock.update({
          ownerLocked: false,
          ownerUnlockedAt: TsUnlock.now(),
          ownerUnlockedBy: op.uid,
          ownerUnlockedByName: op.name || null,
          // بتفتح للتغطية فوراً — مش مستنيين رسالة جديدة من العميل عشان تبان.
          // ده بالظبط سبب وجود الزرار: العميل مستني دلوقتي.
          needsCoverage: true,
          coverageSince: TsUnlock.now(),
          updatedAt: TsUnlock.now(),
        });
        await addConversationNote(
          conversationId,
          `🔓 الإدارة فكّت حصرية المحادثة (كانت مقفولة على ${prevOwnerName}) — بقت متاحة لكل اللي على الشيفت`,
          'system',
          'نظام',
          col,
        );
        return NextResponse.json({ success: true, unlocked: true });
      }
      case 'transferFromAi': {
        // Transfer conversation from AI to a moderator
        const { getFirestore: getFsAi } = await import('firebase-admin/firestore');
        const { Timestamp: TsAi } = await import('firebase-admin/firestore');
        const dbAi = getFsAi();
        await assignConversation(dbAi, { collection: col, conversationId, to: null, reason: 'unassign', by: op.uid });
        // Pick the next HUMAN. Deliberately NOT autoAssignConversation(): that helper
        // now returns the AI when nobody is on shift and writes assignedToAi:true back
        // onto the doc — which would make this button (whose whole purpose is to take a
        // conversation AWAY from the AI) silently re-arm it. When no human is available
        // the conversation stays unassigned so a moderator can pick it up.
        const { findBestModerator: findHuman, assignModerator: assignHuman } = await import('@/lib/whatsapp-firestore');
        const picked = await findHuman(line.brand, col); // brand gate + backlog counted on this line
        const newMod = picked && !picked.isAi ? picked : null;
        if (newMod) {
          await assignHuman(conversationId, newMod.id, newMod.name, col, 'manual', op.uid);
          // Send FCM notification
          try {
            await dbAi.collection('notifications').add({
              userId: newMod.id,
              title: '🙋 محادثة محولة من AI',
              message: `تم تحويل محادثة لك من AI`,
              type: 'whatsapp_escalation',
              link: `/dashboard/whatsapp?conversation=${conversationId}${lineId === 'cveeez' ? '' : `&channel=${lineId}`}`,
              read: false,
              createdAt: TsAi.now(),
            });
          } catch { /* non-fatal */ }
          await addConversationNote(
            conversationId,
            `🤖→👤 تم التحويل من AI إلى ${newMod.name}`,
            'system',
            'نظام',
            col,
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
