import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';

export const dynamic = 'force-dynamic';

// PATCH /api/waha/conversations — mark a gateway conversation read (clear unreadCount).
export async function PATCH(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  let body: { conversationId?: string; action?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 });
  }
  const conversationId = String(body.conversationId || '');
  const phonePart = conversationId.split('__').slice(1).join('__');
  if (!conversationId.includes('__') || !/^\d{10,15}$/.test(phonePart)) {
    return NextResponse.json({ error: 'bad id' }, { status: 400 });
  }
  if (body.action === 'markRead') {
    try {
      await getAdminDb().collection('gateway_conversations').doc(conversationId).update({ unreadCount: 0 });
    } catch (e) {
      console.error('[waha-conversations] markRead failed', e);
    }
  }
  return NextResponse.json({ ok: true });
}
