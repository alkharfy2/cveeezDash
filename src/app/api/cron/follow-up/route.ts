import { isCronAuthorized } from '@/lib/server/cron-auth';
import { NextRequest, NextResponse } from 'next/server';
import { processAutoFollowUps } from '@/lib/whatsapp-firestore';

export const maxDuration = 60;

// POST /api/cron/follow-up — Process auto follow-up messages for leads in "thinking" stage
export async function POST(request: NextRequest) {
  // Verify cron secret or Vercel cron header
  const authHeader = request.headers.get('authorization')?.trim();
  const cronSecret = process.env.CRON_SECRET?.trim();

  if (!isCronAuthorized(authHeader, cronSecret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const result = await processAutoFollowUps();
    return NextResponse.json({
      success: true,
      ...result,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Cron follow-up error:', error);
    return NextResponse.json(
      { error: 'Failed to process follow-ups' },
      { status: 500 }
    );
  }
}

// GET — also support GET for Vercel Cron
export async function GET(request: NextRequest) {
  return POST(request);
}
