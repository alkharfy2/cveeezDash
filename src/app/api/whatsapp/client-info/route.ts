import { getAdminDb } from '@/lib/firebase-admin';
import { loadVisibleConversation } from '@/lib/inbox/conversation-access';
import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getClientForConversation, linkToClient } from '@/lib/whatsapp-firestore';

const CONV_COLLECTIONS: Record<string, string> = {
  cveeez: 'whatsapp_conversations',
  promptmaster: 'sales_whatsapp_conversations',
};

// GET /api/whatsapp/client-info?conversationId=xxx&channel=cveeez
export async function GET(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
    const conversationId = request.nextUrl.searchParams.get('conversationId');
    if (!conversationId) {
      return NextResponse.json({ error: 'conversationId مطلوب' }, { status: 400 });
    }
    const channel = request.nextUrl.searchParams.get('channel') || 'cveeez';
    const col = CONV_COLLECTIONS[channel] || 'whatsapp_conversations';

    const access = await loadVisibleConversation(getAdminDb(), op, conversationId, channel);
    if ('status' in access) return NextResponse.json({ error: access.status === 403 ? 'غير مصرح بعرض المحادثة' : 'المحادثة غير موجودة' }, { status: access.status });
    const result = await getClientForConversation(conversationId, col);
    if (!result) {
      return NextResponse.json({ error: 'المحادثة غير موجودة' }, { status: 404 });
    }

    return NextResponse.json(result);
  } catch (error) {
    console.error('Client info error:', error);
    return NextResponse.json({ error: 'خطأ في جلب بيانات العميل' }, { status: 500 });
  }
}

// POST /api/whatsapp/client-info — Link conversation to client
export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
    const body = await request.json();
    const { conversationId, clientId } = body;

    if (!conversationId || !clientId) {
      return NextResponse.json({ error: 'conversationId و clientId مطلوبان' }, { status: 400 });
    }

    // Route to the right collection so a gateway compound id (session__phone) can't
    // mint a phantom whatsapp_conversations doc via set/merge.
    const linkCollection = conversationId.includes('__') ? 'gateway_conversations' : 'whatsapp_conversations';
    await linkToClient(conversationId, clientId, linkCollection);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Link client error:', error);
    return NextResponse.json({ error: 'خطأ في ربط العميل' }, { status: 500 });
  }
}
