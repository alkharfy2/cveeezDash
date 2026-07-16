import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';

// POST /api/tasks/link-conversation  { taskId, conversationId }
//
// يربط محادثة واتساب المفتوحة بمهمة موجودة من شاشة الإنبوكس. الربط بيتخزّن على
// المهمة في `conversationId` (= مُعرّف مستند المحادثة). بيشتغل بالـAdmin SDK لأن
// المودريتور اللي بيتصفّح الإنبوكس مش بالضرورة هو الـmoderator المعيّن على المهمة،
// فالكتابة client-side هتفشل من firestore.rules (التحديث محصور في مودريتور المهمة/الأدمن).
//
// بيكتب فقط الحقول الميتاداتا الآمنة: conversationId / conversationLinkSource /
// isExternalTask / updatedAt — ومش بيلمس أي حقول تسليم أو مالية (المقفولة في القواعد).
export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;

  const body = await request.json().catch(() => ({}));
  const taskId: string = typeof body?.taskId === 'string' ? body.taskId.trim() : '';
  const conversationId: string =
    typeof body?.conversationId === 'string' ? body.conversationId.trim() : '';

  if (!taskId || !conversationId) {
    return NextResponse.json({ error: 'taskId, conversationId مطلوبة' }, { status: 400 });
  }

  const db = getAdminDb();
  const taskRef = db.collection('tasks').doc(taskId);

  // Gateway threads carry a compound `session__phone` id and live in
  // gateway_conversations. Validate the id resolves there before persisting so a
  // bad compound id can't be stored (which would 404 every downstream reader).
  // Bare-phone ids (official cveeez/promptmaster) keep the prior no-validate path.
  const isGateway = conversationId.includes('__');
  if (isGateway) {
    const gwSnap = await db.collection('gateway_conversations').doc(conversationId).get();
    if (!gwSnap.exists) {
      return NextResponse.json({ error: 'CONVERSATION_NOT_FOUND' }, { status: 404 });
    }
  }

  try {
    const snap = await taskRef.get();
    if (!snap.exists) {
      return NextResponse.json({ error: 'TASK_NOT_FOUND' }, { status: 404 });
    }
    // idempotent: نفس الربط الموجود → no-op
    if ((snap.data() as { conversationId?: string } | undefined)?.conversationId === conversationId) {
      return NextResponse.json({ ok: true, alreadyLinked: true });
    }
    await taskRef.update({
      conversationId,
      conversationLinkSource: 'manual',
      isExternalTask: false,
      updatedAt: Timestamp.now(),
    });
  } catch (e) {
    console.error('link-conversation failed:', e);
    return NextResponse.json({ error: 'LINK_FAILED' }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
