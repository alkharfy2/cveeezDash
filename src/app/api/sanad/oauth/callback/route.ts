import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { resolveSanadRuntime } from '@/lib/sanad/config';
import { readGmailConfig } from '@/lib/sanad/gmail/config';
import { completeConnect, OAUTH_COOKIE } from '@/lib/sanad/gmail/oauth';
import { afterGmailConnected } from '@/lib/sanad/gmail/notify';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Google's redirect target. The state cookie is cleared whatever the outcome; codes never reach a log. */
export async function GET(req: NextRequest) {
  const config = readGmailConfig();
  if (!resolveSanadRuntime(process.env, null).enabled || !config) return new NextResponse(null, { status: 404 });
  const q = req.nextUrl.searchParams, nowMs = Date.now();
  let result = 'error';
  try {
    const db = getAdminDb();
    const outcome = await completeConnect(db, {
      state: q.get('state'), code: q.get('code'), error: q.get('error'), cookie: req.cookies.get(OAUTH_COOKIE)?.value ?? null,
    }, { nowMs, config });
    result = outcome.result;
    if (outcome.result === 'connected') await afterGmailConnected(db, outcome, { nowMs });
  } catch {
    sanadLog.warn('gmail:oauth', 'callback_failed');
  }
  const res = NextResponse.redirect(new URL(`/connect/done?r=${result}`, config.publicOrigin), 303);
  res.cookies.set(OAUTH_COOKIE, '', { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 0 });
  res.headers.set('referrer-policy', 'no-referrer');
  res.headers.set('cache-control', 'no-store');
  return res;
}
