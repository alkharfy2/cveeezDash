import { NextRequest, NextResponse } from 'next/server';
import { getClientForConversation, linkToClient } from '@/lib/whatsapp-firestore';

// GET /api/whatsapp/client-info?conversationId=xxx
export async function GET(request: NextRequest) {
  try {
    const conversationId = request.nextUrl.searchParams.get('conversationId');
    if (!conversationId) {
      return NextResponse.json({ error: 'conversationId مطلوب' }, { status: 400 });
    }

    const result = await getClientForConversation(conversationId);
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
    const body = await request.json();
    const { conversationId, clientId } = body;

    if (!conversationId || !clientId) {
      return NextResponse.json({ error: 'conversationId و clientId مطلوبان' }, { status: 400 });
    }

    await linkToClient(conversationId, clientId);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Link client error:', error);
    return NextResponse.json({ error: 'خطأ في ربط العميل' }, { status: 500 });
  }
}
