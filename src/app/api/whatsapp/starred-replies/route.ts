import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import {
  starReply,
  unstarReplyByMessageId,
  getStarredReplies,
  isMessageStarred,
} from '@/lib/whatsapp-firestore';

export async function GET(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const messageId = request.nextUrl.searchParams.get('messageId');
    const channel = request.nextUrl.searchParams.get('channel') || undefined;

    // Check if a specific message is starred
    if (messageId) {
      const starred = await isMessageStarred(messageId);
      return NextResponse.json({ starred });
    }

    // Get all starred replies (optionally filtered by channel)
    const replies = await getStarredReplies(channel);
    return NextResponse.json({ replies });
  } catch (error) {
    console.error('Get starred replies error:', error);
    return NextResponse.json({ error: 'فشل جلب الردود المميزة' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const body = await request.json();
    const { conversationId, messageId, clientMessage, moderatorReply, channel } = body;

    if (!conversationId || !messageId || !clientMessage || !moderatorReply) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    const id = await starReply({ conversationId, messageId, clientMessage, moderatorReply, channel });
    return NextResponse.json({ success: true, id });
  } catch (error) {
    console.error('Star reply error:', error);
    return NextResponse.json({ error: 'فشل تمييز الرد' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const messageId = request.nextUrl.searchParams.get('messageId');
    const channel = request.nextUrl.searchParams.get('channel');
    if (!messageId) {
      return NextResponse.json({ error: 'messageId required' }, { status: 400 });
    }

    await unstarReplyByMessageId(messageId, channel || undefined);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Unstar reply error:', error);
    return NextResponse.json({ error: 'فشل إلغاء التمييز' }, { status: 500 });
  }
}
