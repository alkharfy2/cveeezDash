import { NextRequest, NextResponse } from 'next/server';
import { requireTaskActorOrSecret } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { samePhoneNumber } from '@/lib/phone';

// GET /api/whatsapp/task-messages?taskId=..&conversationId=..
// Returns ONLY the messages of the WhatsApp conversation linked to a task, for
// the task's assigned designer (or an operator). Reads via the admin SDK so we
// don't have to open whatsapp_messages to designers in firestore.rules.
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const taskId = searchParams.get('taskId') || '';
  const conversationId = searchParams.get('conversationId') || '';
  if (!taskId || !conversationId) {
    return NextResponse.json({ error: 'taskId and conversationId required' }, { status: 400 });
  }

  const actor = await requireTaskActorOrSecret(request, taskId);
  if (actor instanceof NextResponse) return actor;

  // Gateway (WAHA) threads carry a compound `session__phone` id and live in their
  // own collections. Self-detect the transport from the id so a gateway-linked task
  // reads its real messages instead of 404ing against whatsapp_conversations.
  const isGateway = conversationId.includes('__');
  const convCollection = isGateway ? 'gateway_conversations' : 'whatsapp_conversations';
  const msgCollection = isGateway ? 'gateway_messages' : 'whatsapp_messages';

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

  // The conversation must actually belong to this task's client.
  const taskPhone = String(task.clientWhatsapp || task.clientPhone || '');
  if (!samePhoneNumber(String(conv.clientPhone || conversationId), taskPhone)) {
    return NextResponse.json({ error: 'conversation_mismatch' }, { status: 403 });
  }

  // desc + reverse = the LAST 100 messages (asc+limit would return the FIRST 100
  // and silently hide recent messages in long conversations).
  const msgsSnap = await db
    .collection(msgCollection)
    .where('conversationId', '==', conversationId)
    .orderBy('timestamp', 'desc')
    .limit(100)
    .get();

  const messages = msgsSnap.docs.reverse().map((d) => {
    const m = d.data();
    return {
      id: d.id,
      direction: m.direction || 'inbound',
      type: m.type || 'text',
      text: m.content?.text || m.content?.caption || '',
      // storedMediaUrl is our permanent R2 copy; Meta's mediaUrl expires.
      mediaUrl: m.content?.storedMediaUrl || m.content?.mediaUrl || '',
      timestamp: m.timestamp?.toMillis?.() ?? 0,
      status: m.status || '',
      sentByName: m.sentByName || '',
    };
  });

  // Gateway (unofficial transport) has no 24h service window — always sendable.
  const expiresAt = isGateway ? 0 : (conv.serviceWindowExpiresAt?.toMillis?.() ?? 0);
  const windowOpen = isGateway ? true : (conv.isInServiceWindow === true && expiresAt > Date.now());

  return NextResponse.json({
    messages,
    window: { open: windowOpen, expiresAt },
    clientName: conv.clientName || task.clientName || '',
  });
}
