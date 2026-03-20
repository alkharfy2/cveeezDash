import { NextRequest, NextResponse } from 'next/server';
import { getQuickReplies, saveQuickReplies } from '@/lib/whatsapp-firestore';

export async function GET() {
  try {
    const replies = await getQuickReplies();
    return NextResponse.json({ replies });
  } catch (error) {
    console.error('Get quick replies error:', error);
    return NextResponse.json({ error: 'فشل جلب الردود' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { replies } = body;
    if (!Array.isArray(replies)) {
      return NextResponse.json({ error: 'replies must be an array' }, { status: 400 });
    }
    await saveQuickReplies(replies);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Save quick replies error:', error);
    return NextResponse.json({ error: 'فشل حفظ الردود' }, { status: 500 });
  }
}
