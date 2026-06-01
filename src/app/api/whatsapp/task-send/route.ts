import { NextRequest, NextResponse } from 'next/server';
import { requireTaskActorOrSecret } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { samePhoneNumber } from '@/lib/phone';
import { sendTextMessage } from '@/lib/whatsapp-api';
import { saveOutboundMessage } from '@/lib/whatsapp-firestore';
import { rateLimit } from '@/lib/rate-limiter';

// POST /api/whatsapp/task-send  { taskId, conversationId, text }
// Lets the assigned designer (or an operator) send a free-form text message to
// the client of THEIR task only — without access to the full inbox or the
// operator-only /api/whatsapp/send route. Free-form text requires the 24h
// service window to be open; otherwise we refuse (designers don't send templates).
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const taskId: string = body?.taskId || '';
  const conversationId: string = body?.conversationId || '';
  const text: string = typeof body?.text === 'string' ? body.text.trim() : '';

  if (!taskId || !conversationId || !text) {
    return NextResponse.json({ error: 'taskId, conversationId, text مطلوبة' }, { status: 400 });
  }

  const actor = await requireTaskActorOrSecret(request, taskId);
  if (actor instanceof NextResponse) return actor;

  // Abuse guard — cap per-user send rate (protects the WA number).
  const limited = rateLimit(`task-send:${actor.uid}`, { maxRequests: 20, windowMs: 60_000 });
  if (limited) return limited;

  const db = getAdminDb();
  const [taskSnap, convSnap] = await Promise.all([
    db.collection('tasks').doc(taskId).get(),
    db.collection('whatsapp_conversations').doc(conversationId).get(),
  ]);
  if (!taskSnap.exists || !convSnap.exists) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  const task = taskSnap.data()!;
  const conv = convSnap.data()!;

  // The target conversation must belong to this task's client.
  const taskPhone = String(task.clientWhatsapp || task.clientPhone || '');
  if (!samePhoneNumber(String(conv.clientPhone || conversationId), taskPhone)) {
    return NextResponse.json({ error: 'conversation_mismatch' }, { status: 403 });
  }

  // Free-form text needs the 24h customer-service window open.
  const expiresAt = conv.serviceWindowExpiresAt?.toMillis?.() ?? 0;
  const windowOpen = conv.isInServiceWindow === true && expiresAt > Date.now();
  if (!windowOpen) {
    return NextResponse.json(
      { error: 'window_closed', message: 'نافذة الـ 24 ساعة مقفولة — تواصل مع المشرف لإرسال قالب.' },
      { status: 409 },
    );
  }

  // conversationId is the stripped (digits-only) phone — the correct WA target.
  const to = conversationId;
  if (!/^\d{10,15}$/.test(to)) {
    return NextResponse.json({ error: 'رقم المحادثة غير صالح' }, { status: 400 });
  }

  try {
    const waMessageId = await sendTextMessage(to, text);
    await saveOutboundMessage({
      to,
      type: 'text',
      content: { text },
      waMessageId,
      sentBy: actor.uid,
      clientName: task.clientName,
    });
    return NextResponse.json({ success: true, messageId: waMessageId });
  } catch (error) {
    console.error('[task-send] error', error);
    const message = error instanceof Error ? error.message : 'خطأ غير معروف';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
