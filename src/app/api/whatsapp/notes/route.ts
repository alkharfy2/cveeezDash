import { NextRequest, NextResponse } from 'next/server';
import { getConversationNotes, addConversationNote, deleteConversationNote } from '@/lib/whatsapp-firestore';

export async function GET(request: NextRequest) {
  const conversationId = request.nextUrl.searchParams.get('conversationId');
  if (!conversationId) {
    return NextResponse.json({ error: 'conversationId مطلوب' }, { status: 400 });
  }
  try {
    const notes = await getConversationNotes(conversationId);
    return NextResponse.json({ notes });
  } catch (error) {
    console.error('Get notes error:', error);
    return NextResponse.json({ error: 'فشل جلب الملاحظات' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const { conversationId, text, createdBy, createdByName } = await request.json();
    if (!conversationId || !text || !createdBy) {
      return NextResponse.json({ error: 'الحقول المطلوبة ناقصة' }, { status: 400 });
    }
    const id = await addConversationNote(conversationId, text, createdBy, createdByName || 'مودريتور');
    return NextResponse.json({ success: true, id });
  } catch (error) {
    console.error('Add note error:', error);
    return NextResponse.json({ error: 'فشل إضافة الملاحظة' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const { conversationId, noteId } = await request.json();
    if (!conversationId || !noteId) {
      return NextResponse.json({ error: 'conversationId و noteId مطلوبان' }, { status: 400 });
    }
    await deleteConversationNote(conversationId, noteId);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Delete note error:', error);
    return NextResponse.json({ error: 'فشل حذف الملاحظة' }, { status: 500 });
  }
}
