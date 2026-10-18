import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/** Hourly: delete the stalest SendPulse contacts so the account stays under its subscriber cap. */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get('authorization')?.trim() !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    const { runSendpulseCleanup } = await import('@/lib/messenger/sendpulse-cleanup');
    return NextResponse.json({ ok: true, ...(await runSendpulseCleanup()) });
  } catch (e) {
    console.error('[cron/sendpulse-cleanup] failed', e);
    return NextResponse.json({ error: 'run failed' }, { status: 500 });
  }
}
