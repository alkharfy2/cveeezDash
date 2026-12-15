import { safeErrorDetail } from '@/lib/sanad/redact';
import { RecipientSuppressed } from '@/lib/gateway/suppression';
import { suppressionResponse } from '@/lib/gateway/suppression-http';
import { can } from '@/lib/access/capabilities';
import { NextRequest, NextResponse } from 'next/server';
import { isValidRecipient } from '@/lib/whatsapp/identity';
import { requireTaskActorOrSecret } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { samePhoneNumber } from '@/lib/phone';
import { sendTextMessage } from '@/lib/whatsapp-api';
import { saveOutboundMessage } from '@/lib/whatsapp-firestore';
import { rateLimit } from '@/lib/rate-limiter';
import { sendCustomerWahaText } from '@/lib/gateway/customer-send';
import { saveGatewayOutboundMessage } from '@/lib/gateway/save';
import { normalizePhoneForConversationId } from '@/lib/gateway/normalize';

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

  const actor = await requireTaskActorOrSecret(request, taskId, { checkRevoked: conversationId.includes('__') });
  if (actor instanceof NextResponse) return actor;

  // Abuse guard — cap per-user send rate (protects the WA number).
  const limited = rateLimit(`task-send:${actor.uid}`, { maxRequests: 20, windowMs: 60_000 });
  if (limited) return limited;

  // Gateway (WAHA) threads carry a compound `session__phone` id + live in their own
  // collection; self-detect the transport from the id.
  const isGateway = conversationId.includes('__');
  // Staff need the inbox capability; the task's own designer is scoped by the task and keeps its
  // task-page reply window (ScopedConversation), which never needed the inbox.
  if (isGateway && can({ role: actor.role }, 'inbox.view') && !can(actor.access ?? actor, 'inbox.view'))
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const convCollection = isGateway ? 'gateway_conversations' : 'whatsapp_conversations';

  const db = getAdminDb();
  const [taskSnap, convSnap] = await Promise.all([
    db.collection('tasks').doc(taskId).get(),
    db.collection(convCollection).doc(conversationId).get(),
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

  const suppressed = await suppressionResponse({ collection: convCollection, conversationId });
  if (suppressed) return suppressed;
  // Gateway transport: no 24h window; send via the personal number. Session/phone/
  // brand are derived from the EXISTING gateway doc (never client input), mirroring
  // /api/waha/send's security anchor.
  if (isGateway) {
    const session = String(conv.channelNumberId || '');
    const phone = normalizePhoneForConversationId(conv.clientPhone);
    if (!session || !phone) {
      return NextResponse.json({ error: 'conversation missing session/phone' }, { status: 422 });
    }
    // Send and mirror-save in SEPARATE try/catch (mirrors /api/waha/send): once the
    // message is delivered we must report success even if the local mirror write
    // fails, otherwise the designer retries and double-sends to the customer.
    let messageId: string | null = null;
    try {
      messageId = await sendCustomerWahaText({ collection: 'gateway_conversations', conversationId }, session, phone, text);
    } catch (error) {
      if (error instanceof RecipientSuppressed) return NextResponse.json({ error: error.message, code: error.code }, { status: 409 });
      console.error('[task-send] gateway send error', safeErrorDetail(error));
      return NextResponse.json({ error: 'send failed' }, { status: 502 });
    }
    try {
      await saveGatewayOutboundMessage({
        session,
        brandId: conv.brandId || 'unknown',
        channelNumberDisplay: conv.channelNumberDisplay ?? null,
        customerPhone: phone,
        conversationId,
        text,
        providerMessageId: messageId || '',
        sentBy: actor.uid, // authenticated task-actor uid, never client-supplied
        sentByName: actor.name,
      });
    } catch (mirrorErr) {
      console.error('[task-send] gateway mirror save failed (message already sent)', safeErrorDetail(mirrorErr));
    }
    return NextResponse.json({ success: true, messageId });
  }

  // Free-form text needs the 24h customer-service window open (official transport).
  const expiresAt = conv.serviceWindowExpiresAt?.toMillis?.() ?? 0;
  const windowOpen = conv.isInServiceWindow === true && expiresAt > Date.now();
  if (!windowOpen) {
    return NextResponse.json(
      { error: 'window_closed', message: 'نافذة الـ 24 ساعة مقفولة — تواصل مع المشرف لإرسال قالب.' },
      { status: 409 },
    );
  }

  // conversationId is the stripped phone — or the BSUID of a phone-less customer
  // (src/lib/whatsapp/identity.ts); both are valid Cloud API targets.
  const to = conversationId;
  if (!isValidRecipient(to)) {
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
    console.error('[task-send] error', safeErrorDetail(error));
    const message = error instanceof Error ? error.message : 'خطأ غير معروف';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
