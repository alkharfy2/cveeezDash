import { NextRequest, NextResponse } from 'next/server';
import { updateModeratorLastSeen } from '@/lib/whatsapp-firestore';

export async function POST(request: NextRequest) {
  try {
    const { userId } = await request.json();
    if (!userId || typeof userId !== 'string') {
      return NextResponse.json({ error: 'Missing userId' }, { status: 400 });
    }

    await updateModeratorLastSeen(userId);
    return NextResponse.json({ ok: true });
  } catch (error: any) {
    console.error('Heartbeat error:', error);
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}
