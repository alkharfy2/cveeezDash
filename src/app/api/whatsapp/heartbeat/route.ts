import { NextResponse, NextRequest } from 'next/server';
import { updateModeratorLastSeen } from '@/lib/whatsapp/distribution';
import { requireOperator } from '@/lib/api-auth';

export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    // Identity comes from the verified token — never trust a client-supplied userId.
    await updateModeratorLastSeen(op.uid);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('heartbeat error:', error);
    return NextResponse.json({ error: 'Failed to update heartbeat' }, { status: 500 });
  }
}
