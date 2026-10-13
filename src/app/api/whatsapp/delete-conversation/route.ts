import { NextRequest, NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { recordAudit } from '@/lib/audit/audit-log';
import { getChannelById } from '@/lib/channel-config';

// DELETE /api/whatsapp/delete-conversation — ARCHIVES a conversation (never deletes).
//
// Owner rule (2026-10-08, DASHBOARD_V2_PLAN.md ق31/ق32): nothing is deleted. This used to
// batch-delete the conversation and every message in it — any operator could wipe a
// customer's whole history with one click. Now the conversation is stamped as archived
// (who/when/why) and drops out of the inbox until the customer writes again
// (src/lib/whatsapp/archive.ts). Messages are untouched. The route path and method stay
// the same so existing clients keep working.
export async function DELETE(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const { conversationId, channel, reason } = await request.json();
    if (!conversationId || typeof conversationId !== 'string') {
      return NextResponse.json({ error: 'conversationId مطلوب' }, { status: 400 });
    }

    const db = getAdminDb();
    // Every inbox channel archives the same way (a stamp the inbox filter reads). This used to
    // pick only between the two official lines, so a Messenger (PSID) or gateway
    // (`session__phone`) id was looked up in whatsapp_conversations → «المحادثة مش موجودة».
    const convsCollection = getChannelById(String(channel || 'cveeez'))?.conversationsCollection || 'whatsapp_conversations';
    const ref = db.collection(convsCollection).doc(conversationId);
    const snap = await ref.get();
    if (!snap.exists) return NextResponse.json({ error: 'المحادثة مش موجودة' }, { status: 404 });

    const archiveReason = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 300) : 'manual_archive';
    await ref.update({
      archivedAt: Timestamp.now(),
      archivedBy: op.uid,
      archiveReason,
    });
    await recordAudit({
      action: 'conversation.archive',
      actorUid: op.uid,
      actorName: op.name ?? null,
      target: { collection: convsCollection, id: conversationId },
      reason: archiveReason,
    });

    return NextResponse.json({ success: true, archived: true, conversationId });
  } catch (error) {
    console.error('Archive conversation error:', error);
    const message = error instanceof Error ? error.message : 'خطأ غير معروف';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
