import { NextRequest, NextResponse } from 'next/server';
import { pollMessengerInbox } from '@/lib/messenger/poll-import';

// GET /api/messenger/poll — pull new Messenger messages via Graph reads.
// Workaround for Standard Access (Meta withholds public `messages` webhooks
// until App Review). Callable by cron-job.org (Bearer CRON_SECRET) and also
// piggybacked on the WhatsApp webhook. `?force=1` bypasses the 3-min throttle.
export async function GET(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const force = request.nextUrl.searchParams.get('force') === '1';
    const result = await pollMessengerInbox({ force });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error('Messenger poll error:', error);
    return NextResponse.json({ error: 'poll failed' }, { status: 500 });
  }
}
