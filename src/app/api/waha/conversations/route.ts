import { assignConversation } from '@/lib/whatsapp/assign';
import { assignmentLogFields } from '@/lib/whatsapp/assignment-log';
import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { isGatewayConversationId } from '@/lib/gateway/normalize';

export const dynamic = 'force-dynamic';

const CONV_COLLECTION = 'gateway_conversations';

// PATCH /api/waha/conversations — gateway conversation mutations.
// Parity with the messenger route (markRead / updateStatus / updateTags / assign /
// toggleAiPause), all Admin-SDK writes to gateway_conversations. Gateway is an
// unofficial personal-number transport with no ad attribution, so the WhatsApp
// route's phone-CAPI / feedback side-effects are intentionally NOT run here — the
// sale + Purchase path lives in the (gateway-aware) register-sale route.
// Unknown actions return 400 (not a misleading { ok: true }) so a missing feature
// surfaces as an error toast instead of silently discarding the moderator's edit.
export async function PATCH(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 });
  }

  const conversationId = String(body.conversationId || '');
  const action = String(body.action || '');
  // Phone threads are `<session>__<digits>`; customers WhatsApp hides the number for are `<session>__lid_<digits>`.
  // Accepting only the first silently refused every tag/stage/assign/AI-pause on ~1 in 4 active threads (Oct-11).
  if (!isGatewayConversationId(conversationId)) {
    return NextResponse.json({ error: 'bad id' }, { status: 400 });
  }
  if (!action) {
    return NextResponse.json({ error: 'action مطلوب' }, { status: 400 });
  }

  const ref = getAdminDb().collection(CONV_COLLECTION).doc(conversationId);
  const now = Timestamp.now();

  try {
    switch (action) {
      case 'markRead':
        await ref.set({ unreadCount: 0, updatedAt: now }, { merge: true });
        break;

      case 'updateStatus': {
        const status = String(body.status || '');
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
        // TransferDialog posts action:'transfer'; a plain reassignment posts 'assign'.
        // Both set the moderator; 'transfer' also clears any AI ownership (gateway is
        // co-pilot only, but keep it consistent with the official route).
        const moderatorId = body.moderatorId as string | undefined;
        const moderatorName = body.moderatorName as string | undefined;
        if (!moderatorId || !moderatorName) {
          return NextResponse.json({ error: 'moderatorId و moderatorName مطلوبان' }, { status: 400 });
        }
        const patch: Record<string, unknown> = {
          ...assignmentLogFields(moderatorId, 'manual', auth.uid),
          assignedModerator: moderatorId,
          assignedModeratorName: moderatorName,
          updatedAt: now,
        };
        if (action === 'transfer') patch.assignedToAi = false;
        const result = await (async () => {
          const assignmentDb = getAdminDb();
          const assignmentParams: import('@/lib/whatsapp/assign').AssignmentParams = { collection: CONV_COLLECTION, conversationId, to: moderatorId, name: moderatorName, reason: 'manual', by: auth.uid, transferLock: ['admin', 'team_leader', 'moderator_manager'].includes(auth.role) };
          return assignmentDb.runTransaction(async tx => {
            const assignmentRef = assignmentDb.collection(assignmentParams.collection).doc(assignmentParams.conversationId);
            const currentSnap = await tx.get(assignmentRef);
            const callerPatch: Record<string, unknown> = patch;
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
        // «التصنيف» — same writer as the official lines (stage-write.ts). بيفكر = عميل مهم → Lead for cveeez threads
        // with a known number (cveeez's pixel until each brand's own pixel is wired into sending).
        const { setConversationStage } = await import('@/lib/whatsapp/stage-write');
        const { sendLeadEvent } = await import('@/lib/facebook-conversions');
        try {
          const result = await setConversationStage(getAdminDb(), CONV_COLLECTION, conversationId, body, auth, {
            sendLead: async c => c.brandId === 'cveeez' && !!c.clientPhone
              && (await sendLeadEvent({ phone: String(c.clientPhone), externalId: c.clientId ? String(c.clientId) : undefined })).success,
          });
          return NextResponse.json({ success: true, ok: true, ...result });
        } catch (e) {
          if (e instanceof RangeError) return NextResponse.json({ error: e.message }, { status: 400 });
          throw e;
        }
      }

      default:
        return NextResponse.json({ error: `إجراء غير مدعوم على البوابة: ${action}` }, { status: 400 });
    }
  } catch (e) {
    console.error('[waha-conversations] update failed', action, e);
    return NextResponse.json({ error: 'فشل تحديث المحادثة' }, { status: 500 });
  }

  return NextResponse.json({ success: true, ok: true });
}
