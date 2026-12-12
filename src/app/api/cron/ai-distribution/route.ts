import { isCronAuthorized } from '@/lib/server/cron-auth';
import { assignConversation } from '@/lib/whatsapp/assign';
import { NextRequest, NextResponse } from 'next/server';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { findBestModerator } from '@/lib/whatsapp/distribution';
import { moderatorAssignmentFields } from '@/lib/whatsapp/conversations';
import { addConversationNote } from '@/lib/whatsapp-firestore';
import { isLocked } from '@/lib/whatsapp/ownership';
import { officialLine } from '@/lib/whatsapp/official-line';
import { canAiTakeOver } from '@/lib/whatsapp/ai-policy';
import { sendPushToUsers } from '@/lib/push-fcm';

/**
 * Hands conversations the AI is holding back to a person once people are available.
 *
 * Owner decision (2026-10-08, ق8/ج6): the AI covers 00:00–09:00 only while nobody is active.
 * When the window closes — or a moderator comes online — a customer still WAITING on the AI
 * should reach a human. Only threads whose last message is the customer's and is recent move;
 * the AI's long tail of old night conversations stays put, so moderators are not flooded and
 * nothing already answered changes hands. PromptMaster's AI never owns threads, so only the
 * cveeez line is scanned.
 */
const WAITING_WINDOW_MS = 12 * 60 * 60 * 1000;
const MAX_PER_RUN = 10;

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (!isCronAuthorized(authHeader, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    const db = getAdminDb();
    const line = officialLine('cveeez');

    // Still the AI's time (night, nobody active): leave everything where it is.
    const ai = await canAiTakeOver(line.id);
    if (ai.ok) return NextResponse.json({ ok: true, skipped: 'ai_window_open', handedBack: 0 });

    // Only AI-held threads are read (index: status, lastMessageDirection, assignedToAi,
    // lastMessageAt) — most runs return nothing, so the job costs almost no reads.
    const waiting = await db.collection(line.conversations)
      .where('status', '==', 'active')
      .where('lastMessageDirection', '==', 'inbound')
      .where('assignedToAi', '==', true)
      .where('lastMessageAt', '>', Timestamp.fromMillis(Date.now() - WAITING_WINDOW_MS))
      .orderBy('lastMessageAt', 'asc')
      .limit(50)
      .get();

    let handedBack = 0;
    for (const doc of waiting.docs) {
      if (handedBack >= MAX_PER_RUN) break;
      const data = doc.data();
      if (data.assignedToAi !== true || isLocked(data)) continue;

      const next = await findBestModerator(line.brand, line.conversations);
      if (!next || next.isAi) break; // nobody on shift for this brand yet

      const result = await (async () => {
        const assignmentDb = db;
        const assignmentParams: import('@/lib/whatsapp/assign').AssignmentParams = { collection: line.conversations, conversationId: doc.id, to: next.id, name: next.name, reason: 'ai_handback', guard: c => c.assignedToAi === true && c.lastMessageDirection === 'inbound' && !isLocked(c) };
        return assignmentDb.runTransaction(async tx => {
          const assignmentRef = assignmentDb.collection(assignmentParams.collection).doc(assignmentParams.conversationId);
          const currentSnap = await tx.get(assignmentRef);
          const callerPatch: Record<string, unknown> = {
            ...moderatorAssignmentFields(next.id, next.name, 'ai_handback'),
            aiHandbackAt: Timestamp.now(),
            escalationHistory: FieldValue.arrayUnion({
              from: 'AI', to: next.id, at: Timestamp.now(), reason: `ai_handback:${ai.reason}`,
            }),
          };
          const { assignedModerator, assignedModeratorName, assignedToAi, assignmentLog, ...facts } = callerPatch;
          const result = await assignConversation(assignmentDb, { ...assignmentParams, transaction: tx });
          if (currentSnap.exists && result.changed) tx.update(assignmentRef, { ...facts, ...(result.changed ? result.ownershipFields : {}) });
          return result;
        });
      })();
      const moved = result.changed;
      if (!moved) continue;

      const clientName = (data.clientName as string) || (data.clientPhone as string) || 'عميل';
      await addConversationNote(
        doc.id,
        `🤖➡️👤 الـAI سلّم المحادثة لـ${next.name} (فيه مودريتور متاح)`,
        'system',
        'نظام التوزيع',
        line.conversations,
      );
      await sendPushToUsers({
        userIds: [next.id],
        title: '👤 محادثة مستنية رد اتحولت لك',
        body: `${clientName} — كانت مع الـAI`,
        conversationId: doc.id,
        event: 'whatsapp_escalation',
      });
      handedBack++;
    }

    return NextResponse.json({ ok: true, reason: ai.reason, scanned: waiting.size, handedBack });
  } catch (err) {
    console.error('[ai-distribution] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
