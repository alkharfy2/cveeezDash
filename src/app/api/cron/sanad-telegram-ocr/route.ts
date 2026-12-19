import { NextRequest, NextResponse } from 'next/server';
import { isCronAuthorized } from '@/lib/server/cron-auth';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';
export const maxDuration = 480;

/** 04:20 UTC Sun–Thu (20 4 * * 0-4), before the morning allocation (DECISIONS #118). */
export async function GET(request: NextRequest) {
  if (!isCronAuthorized(request.headers.get('authorization'), process.env.CRON_SECRET?.trim())) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    const { runSanadTelegramOcr } = await import('@/lib/sanad/jobs/run-telegram-ocr');
    return NextResponse.json(await runSanadTelegramOcr());
  } catch {
    sanadLog.error('cron:sanad-telegram-ocr', 'run failed', { errorClass: 'collection_failed' });
    return NextResponse.json({ error: 'run failed' }, { status: 500 });
  }
}
