import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { resolveSanadRuntime } from '@/lib/sanad/config';
import { runDigests } from '@/lib/sanad/daily/digest';
import { privateR2Store } from '@/lib/sanad/storage/r2-private';
import type { SanadBlobStore } from '@/lib/sanad/storage/blob-store';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get('authorization')?.trim() !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    if (!resolveSanadRuntime(process.env, null).enabled) return NextResponse.json({ skipped: 'disabled' });
    // Resolve storage only on actual preparation, so an off tick is exactly one config read.
    let store: SanadBlobStore | undefined;
    const lazyStore: SanadBlobStore = {
      put: (...args) => (store ??= privateR2Store()).put(...args),
      get: (...args) => (store ??= privateR2Store()).get(...args),
      delete: (...args) => (store ??= privateR2Store()).delete(...args),
    };
    const result = await runDigests({ db: getAdminDb(), blobStore: lazyStore }, { nowMs: Date.now(), budgetMs: 45_000 });
    return NextResponse.json(result);
  } catch {
    sanadLog.error('cron:sanad-daily', 'tick failed');
    return NextResponse.json({ error: 'sanad_daily_failed' }, { status: 500 });
  }
}
export const POST = GET;
