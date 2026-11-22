import { NextRequest, NextResponse } from 'next/server';
import { getSanadRuntime } from '@/lib/sanad/config';
import { sanadLog } from '@/lib/sanad/redact';
import { privateR2Store, SanadStorageMisconfigured } from '@/lib/sanad/storage/r2-private';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get('authorization')?.trim() !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    if (!(await getSanadRuntime()).enabled) return NextResponse.json({ ok: true, skipped: 'disabled' });
    const blobStore = privateR2Store();
    const { getAdminDb } = await import('@/lib/firebase-admin');
    const { runSanadPurge } = await import('@/lib/sanad/funnel/purge');
    const nowMs = Date.now();
    return NextResponse.json({ ok: true, ...await runSanadPurge({ db: getAdminDb(), blobStore }, nowMs,
      { deadlineMs: nowMs + 240_000 }) });
  } catch (error) {
    if (error instanceof SanadStorageMisconfigured) return NextResponse.json({ ok: true, skipped: 'storage_unconfigured' });
    sanadLog.error('cron:sanad-purge', 'failed');
    return NextResponse.json({ error: 'run failed' }, { status: 500 });
  }
}
