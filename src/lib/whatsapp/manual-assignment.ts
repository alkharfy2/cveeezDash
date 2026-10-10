import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { assignConversation } from './assign';
import type { assignModerator, addConversationNote } from '../whatsapp-firestore';
const MANAGER_ROLES: ReadonlySet<string> = new Set(['admin', 'team_leader', 'moderator_manager']);

/** Shared route logic with explicit server dependencies for offline tests. */
export async function handleManualAssignment(
  body: { action: 'assign' | 'transfer'; conversationId: string; moderatorId?: string; moderatorName?: string; transferNote?: string },
  op: { role: string; uid: string; name?: string },
  col: string,
  deps: { db: () => Firestore; assignModerator: typeof assignModerator; addConversationNote: typeof addConversationNote },
): Promise<Response> {
  try {
  const { conversationId, moderatorId, moderatorName } = body;
  if (body.action === 'assign') {
    if (!moderatorId || !moderatorName) {
      return Response.json({ error: 'moderatorId و moderatorName مطلوبان' }, { status: 400 });
    }
    // نقل الملكية للإدارة بس — شوف التعليق على `transfer` تحت.
    if (!MANAGER_ROLES.has(op.role) && moderatorId !== op.uid) {
      return Response.json({ error: 'تعيين محادثة لشخص تاني للإدارة فقط' }, { status: 403 });
    }
    await deps.assignModerator(conversationId, moderatorId, moderatorName, col, 'manual', op.uid, MANAGER_ROLES.has(op.role));

  } else {
    if (!moderatorId || !moderatorName) {
      return Response.json({ error: 'moderatorId و moderatorName مطلوبان' }, { status: 400 });
    }
    // ⚠️ ده كان `requireOperator` وبس — يعني أي مودريتور كان يقدر ينده الروت
    // ده بنفسه وينقل ملكية محادثة زميله **المقفولة ببيع** لنفسه، وياخد العميل
    // والعمولة. وده كان بيدوس على الحارس اللي تحت بـ60 سطر بالظبط: فك الحصرية
    // مقصور على الإدارة عشان «لو المودريتور قدر يفك القفل بنفسه، مكانش القفل
    // هيبقى قفل» — والتحويل كان بيوصل لنفس النتيجة من باب مفتوح.
    // وأسوأ حاجة إن الملاحظة اللي بتتكتب تحت بتسجّل السرقة كأنها تحويل شرعي.
    if (!MANAGER_ROLES.has(op.role)) {
      return Response.json({ error: 'تحويل المحادثات للإدارة فقط' }, { status: 403 });
    }
    const dbTrans = deps.db();

    // ── التحويل هو الطريق **الوحيد** لنقل ملكية محادثة (سياسة الحصرية) ────
    // بنقرا الصاحب الحالي قبل الكتابة عشان نسجّل «متحوّلة من … إلى …» زي ما
    // المالك طلب. من غير القراءة دي كان التحويل بيمسح أثره: المحادثة بتظهر
    // عند الجديد كأنها بتاعته من الأول، ومحدش يعرف إنها اتحوّلت ولا من مين.
    const convRef = dbTrans.collection(col).doc(conversationId);
    const prevSnap = await convRef.get();
    const prev = (prevSnap.data() || {}) as Record<string, unknown>;
    const prevOwnerName = (prev.ownerModeratorName || prev.assignedModeratorName || null) as string | null;

    const wasLocked = prev.ownerLocked === true;
    const transfer = await (async () => {
      const assignmentDb = dbTrans;
      const assignmentParams: import('@/lib/whatsapp/assign').AssignmentParams = { collection: col, conversationId, to: moderatorId, name: moderatorName, reason: 'manual', by: op.uid, transferLock: true, expectedOwner: (prev.assignedModerator as string) || null };
      return assignmentDb.runTransaction(async tx => {
        const assignmentRef = assignmentDb.collection(assignmentParams.collection).doc(assignmentParams.conversationId);
        const currentSnap = await tx.get(assignmentRef);
        const current = currentSnap.data() || {};
        const callerPatch: Record<string, unknown> = ((current: FirebaseFirestore.DocumentData) => ({
          transferredFrom: current.ownerLocked === true && current.ownerModerator ? current.ownerModerator : current.assignedModerator || null,
          transferredFromName: current.ownerModeratorName || current.assignedModeratorName || null,
          transferredAt: Timestamp.now(),
          needsCoverage: false, coverageSince: null, coveredBy: [], updatedAt: Timestamp.now(),
          // القفل بيتنقل مع الملكية، مش بيتفك. العميل المشتري بيفضل حصري —
          // بس بقى حصري للمودريتور الجديد. لو كنا فكينا القفل، أول رسالة من
          // العميل كانت هتفتح المحادثة لكل الفريق تاني وتلغي الحصرية بالتحويل.
          ...(current.ownerLocked === true ? {
            ownerModerator: moderatorId,
            ownerModeratorName: moderatorName,
            ownerLockedAt: Timestamp.now(),
            ownerLockedReason: 'transfer',
          } : {}),
        }))(current);
        const { assignedModerator, assignedModeratorName, assignedToAi, assignmentLog, ...facts } = callerPatch;
        const result = await assignConversation(assignmentDb, { ...assignmentParams, transaction: tx });
        if (currentSnap.exists && result.changed) tx.update(assignmentRef, { ...facts, ...(result.changed ? result.ownershipFields : {}) });
        return result;
      });
    })();
    if (!transfer.changed) return Response.json({ error: transfer.reason }, { status: 409 });

    const { transferNote } = body;
    const transferredBy = op.name || op.uid;
    const fromLabel = prevOwnerName || 'بدون صاحب';
    await deps.addConversationNote(
      conversationId,
      `🔄 تحويل من ${fromLabel} إلى ${moderatorName}${wasLocked ? ' (محادثة مقفولة — الملكية اتنقلت)' : ''}`
        + `${transferNote ? ` — ${transferNote}` : ''}`
        + `${transferredBy ? ` · بواسطة ${transferredBy}` : ''}`,
      'system',
      'نظام',
      col,
    );

  }
  return Response.json({ success: true });
  } catch (error) {
    if (error instanceof RangeError) return Response.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
