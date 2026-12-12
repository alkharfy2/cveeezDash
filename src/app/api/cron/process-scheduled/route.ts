import { isCronAuthorized } from '@/lib/server/cron-auth';
import { NextRequest, NextResponse } from 'next/server';
import { processDueScheduledMessages } from '@/lib/whatsapp/process-scheduled';

export const maxDuration = 60;

/**
 * Daily safety-net cron — drains pending scheduled_messages whose scheduledAt
 * has elapsed. The webhook also processes them opportunistically via after()
 * so task-status templates fire close to their 5-min target during active
 * traffic; this cron catches anything missed during quiet periods.
 */
export async function POST(request: NextRequest) {
  const authHeader = request.headers.get('authorization')?.trim();
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!isCronAuthorized(authHeader, cronSecret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const result = await processDueScheduledMessages(50);
    return NextResponse.json(result);
  } catch (err) {
    console.error('process-scheduled cron error:', err);
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  return POST(request);
}
