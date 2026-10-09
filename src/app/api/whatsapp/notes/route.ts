import { getAdminDb } from '@/lib/firebase-admin';
import { loadVisibleConversation } from '@/lib/inbox/conversation-access';
import { NextRequest, NextResponse } from 'next/server';
import { getConversationNotes, addConversationNote, deleteConversationNote } from '@/lib/whatsapp-firestore';
import { requireOperator } from '@/lib/api-auth';

import { NOTES_CONVERSATION_COLLECTIONS as CONV_COLLECTIONS } from '@/lib/inbox/notes-config';

export async function GET(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  const conversationId = request.nextUrl.searchParams.get('conversationId');
  if (!conversationId) {
    return NextResponse.json({ error: 'conversationId مطلوب' }, { status: 400 });
  }
  const channel = request.nextUrl.searchParams.get('channel') || 'cveeez';
  const col = CONV_COLLECTIONS[channel] || 'whatsapp_conversations';
  try {
    const access = await loadVisibleConversation(getAdminDb(), op, conversationId, channel);
    if ('status' in access) return NextResponse.json({ error: access.status === 403 ? 'غير مصرح بعرض المحادثة' : 'المحادثة غير موجودة' }, { status: access.status });
    const notes = await getConversationNotes(conversationId, col);
    return NextResponse.json({ notes });
  } catch (error) {
    console.error('Get notes error:', error);
    return NextResponse.json({ error: 'فشل جلب الملاحظات' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
    const { conversationId, text, channel } = await request.json();
    if (!conversationId || !text) {
      return NextResponse.json({ error: 'الحقول المطلوبة ناقصة' }, { status: 400 });
    }
    const col = CONV_COLLECTIONS[channel] || 'whatsapp_conversations';
    // The author is the signed-in caller, never a request field (anyone could sign a note as an admin).
    const id = await addConversationNote(conversationId, text, op.uid, op.name || 'مودريتور', col);
    return NextResponse.json({ success: true, id });
  } catch (error) {
    console.error('Add note error:', error);
    return NextResponse.json({ error: 'فشل إضافة الملاحظة' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
    const { conversationId, noteId, channel } = await request.json();
    if (!conversationId || !noteId) {
      return NextResponse.json({ error: 'conversationId و noteId مطلوبان' }, { status: 400 });
    }
    const col = CONV_COLLECTIONS[channel] || 'whatsapp_conversations';
    await deleteConversationNote(conversationId, noteId, col, op.uid);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Delete note error:', error);
    return NextResponse.json({ error: 'فشل حذف الملاحظة' }, { status: 500 });
  }
}
