import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getQuickReplies, saveQuickReplies } from '@/lib/whatsapp-firestore';

export async function GET(request: Request) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
    const scope = new URL(request.url).searchParams.get('scope') || 'global';
    const replies = await getQuickReplies(scope);
    return NextResponse.json({ replies });
  } catch (error) {
    console.error('Get quick replies error:', error);
    return NextResponse.json({ error: 'فشل جلب الردود' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
    const body = await request.json();
    const { replies, scope } = body;
    if (!Array.isArray(replies)) {
      return NextResponse.json({ error: 'replies must be an array' }, { status: 400 });
    }
    await saveQuickReplies(replies, typeof scope === 'string' ? scope : 'global');
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Save quick replies error:', error);
    return NextResponse.json({ error: 'فشل حفظ الردود' }, { status: 500 });
  }
}
