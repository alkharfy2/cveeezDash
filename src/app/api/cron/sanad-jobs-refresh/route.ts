import { NextRequest, NextResponse } from 'next/server';
import { isCronAuthorized } from '@/lib/server/cron-auth';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Sanad Phase B — daily dry collection of public job postings (PLAN.md v1.4 B3, B7).
 *
 * Runs only when ALL hold: CRON_SECRET matches, SANAD_ENABLED=true (and not killed), SANAD_JOBS_COLLECT=true,
 * and today is a Cairo working day. JSearch needs JSEARCH_API_KEYS (or legacy JSEARCH_API_KEY); Telegram needs nothing. Otherwise it
 * answers 200 "skipped" so the cron log stays quiet. Public data only; it sends nothing to anyone.
 * The run itself lives in `runSanadCollection` (shared with the admin's manual button).
 *
 * `?wave=workers` (#146): the worker fields' searches, `?wave=areas` (#159): any job, town by town, `?wave=telegram` (#159): the public
 * channels, on Fridays and Saturdays too, `?wave=indeed` (#162): Indeed's newest, every day, once the server holds SANAD_INDEED_API_KEY,
 * `?wave=bulletin` (#163): the labour ministry's bulletin, every day: reads an issue that is new or was last read a week ago. Without a wave: the
 * first fields' searches.
 *
 * SANAD_JSEARCH_MONTHLY_CAP (default 200 per key) caps each key and scales the total ledger cap.
 * Every key's remaining provider quota is checked; exhausted/rejected keys rotate automatically.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!isCronAuthorized(request.headers.get('authorization'), secret)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    const { isRunWave, runSanadCollection } = await import('@/lib/sanad/jobs/run');
    const wave = request.nextUrl.searchParams.get('wave') ?? 'core';
    if (!isRunWave(wave)) return NextResponse.json({ error: 'unknown wave' }, { status: 400 });
    return NextResponse.json(await runSanadCollection({ wave, publishPicture: wave === 'bulletin' ? publishBulletinPage : undefined }));
  } catch (e) {
    sanadLog.error('cron:sanad-jobs-refresh', 'failed', e);
    return NextResponse.json({ error: 'run failed' }, { status: 500 });
  }
}

/** A page of the ministry's public bulletin, and nothing else: its own folder, «38/037.jpg», a JPEG. */
async function publishBulletinPage(name: string, jpeg: Uint8Array): Promise<string> {
  if (!/^\d{1,4}\/\d{3}\.jpg$/.test(name) || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('not a bulletin page');
  const { PutObjectCommand } = await import('@aws-sdk/client-s3');
  const { r2Client, R2_BUCKET, R2_PUBLIC_URL } = await import('@/lib/r2');
  if (!R2_PUBLIC_URL) throw new Error('no public address');
  const Key = `sanad/labour-bulletin/${name}`;
  await r2Client.send(new PutObjectCommand({ Bucket: R2_BUCKET, Key, Body: jpeg, ContentType: 'image/jpeg', CacheControl: 'public, max-age=31536000' }));
  return `${R2_PUBLIC_URL}/${Key}`;
}
