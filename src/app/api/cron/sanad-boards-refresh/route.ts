import { NextRequest, NextResponse } from 'next/server';
import { isCronAuthorized } from '@/lib/server/cron-auth';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';
export const maxDuration = 480;

/** 07:15 UTC Sun–Thu; manual runs use the authenticated admin collect-now API. */
export async function GET(request: NextRequest) {
  if (!isCronAuthorized(request.headers.get('authorization'), process.env.CRON_SECRET?.trim())) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    const { runSanadBoards } = await import('@/lib/sanad/jobs/run-boards');
    return NextResponse.json(await runSanadBoards());
  } catch {
    sanadLog.error('cron:sanad-boards-refresh', 'run failed', { errorClass: 'collection_failed' });
    return NextResponse.json({ error: 'run failed' }, { status: 500 });
  }
}
