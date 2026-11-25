import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { resolveSanadRuntime } from '@/lib/sanad/config';
import { readGmailConfig } from '@/lib/sanad/gmail/config';
import { OAUTH_COOKIE, OAUTH_STATE_TTL_MS, startConnect } from '@/lib/sanad/gmail/oauth';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const notFound = () => new NextResponse(null, { status: 404 });

/**
 * POST from the connect page's own form only (same-origin check: no cross-site "connect my Gmail
 * to someone else's link"). 303 to Google with the state cookie, or back to a result page.
 */
export async function POST(req: NextRequest) {
  const config = readGmailConfig();
  if (!resolveSanadRuntime(process.env, null).enabled || !config) return notFound();
  const home = new URL(config.publicOrigin), done = (r: string) => NextResponse.redirect(new URL(`/connect/done?r=${r}`, home), 303);
  const site = req.headers.get('sec-fetch-site'), origin = req.headers.get('origin');
  if ((site && site !== 'same-origin') || (origin && origin !== home.origin) || req.headers.get('host') !== home.host) return done('invalid');
  let token = '';
  try {
    const form = await req.formData(), value = form.get('token');
    token = typeof value === 'string' ? value : '';
  } catch { return done('invalid'); }
  try {
    const r = await startConnect(getAdminDb(), token, { nowMs: Date.now(), config, userAgent: req.headers.get('user-agent') });
    if (r.kind === 'embedded') return NextResponse.redirect(new URL(`/connect/${encodeURIComponent(token)}`, home), 303);
    if (r.kind === 'invalid') return done('expired');
    const res = NextResponse.redirect(r.url, 303);
    res.cookies.set(OAUTH_COOKIE, r.cookie, { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: OAUTH_STATE_TTL_MS / 1000 });
    res.headers.set('referrer-policy', 'no-referrer');
    res.headers.set('cache-control', 'no-store');
    return res;
  } catch {
    sanadLog.warn('gmail:oauth', 'start_failed');
    return done('error');
  }
}
