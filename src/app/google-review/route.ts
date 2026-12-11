import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { createReviewerSession, REVIEWER_COOKIE, REVIEWER_DEMO_PATH, REVIEWER_TTL_MS } from '@/lib/sanad/gmail/reviewer-access';
import { readGmailConfig } from '@/lib/sanad/gmail/config';
import { sanadLog } from '@/lib/sanad/redact';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export async function GET(req: NextRequest) {
  try {
    const config = readGmailConfig();
    if (!config) return new NextResponse(null, { status: 404 });
    const id = await createReviewerSession(getAdminDb(), req.nextUrl.searchParams.get('k'), Date.now());
    if (!id) return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    const res = NextResponse.redirect(new URL(REVIEWER_DEMO_PATH, config.publicOrigin), 303);
    res.cookies.set(REVIEWER_COOKIE, id, { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: REVIEWER_TTL_MS / 1000 });
    res.headers.set('cache-control', 'no-store'); res.headers.set('referrer-policy', 'no-referrer');
    res.headers.set('x-robots-tag', 'noindex, nofollow');
    return res;
  } catch { sanadLog.warn('gmail:reviewer', 'session_failed'); return new NextResponse(null, { status: 404 }); }
}
