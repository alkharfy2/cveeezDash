import { createHash, timingSafeEqual } from 'node:crypto';
import { gmailCallbackPath } from '@/lib/sanad/gmail/reviewer-access';
import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { resolveSanadRuntime } from '@/lib/sanad/config';
import { readGmailConfig } from '@/lib/sanad/gmail/config';
import { completeConnect, OAUTH, OAUTH_COOKIE, ownerKindOf } from '@/lib/sanad/gmail/oauth';
import { afterGmailConnected } from '@/lib/sanad/gmail/notify';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Google's redirect target. The state cookie is cleared whatever the outcome; codes never reach a log. */
export async function GET(req: NextRequest) {
  const config = readGmailConfig();
  if (!resolveSanadRuntime(process.env, null).enabled || !config) return new NextResponse(null, { status: 404 });
  const q = req.nextUrl.searchParams, nowMs = Date.now();
  let result = 'error', kind: string | null = null;
  try {
    const db = getAdminDb();
    const state = q.get('state'), binding = req.cookies.get(OAUTH_COOKIE)?.value;
    if (state && binding && /^[A-Za-z0-9_-]{43}$/.test(state) && /^[A-Za-z0-9_-]{43}$/.test(binding)) {
      const saved = (await db.doc(`${OAUTH.states}/${createHash('sha256').update(state).digest('hex')}`).get()).data();
      const hash = createHash('sha256').update(binding).digest();
      if (saved && typeof saved.bindingHash === 'string' && /^[a-f0-9]{64}$/.test(saved.bindingHash)
        && timingSafeEqual(Buffer.from(saved.bindingHash, 'hex'), hash) && saved.kind === 'reviewer'
        && typeof saved.ownerId === 'string' && ownerKindOf(saved.ownerId) === 'reviewer') kind = 'reviewer';
    }
    const outcome = await completeConnect(db, {
      state: q.get('state'), code: q.get('code'), error: q.get('error'), cookie: req.cookies.get(OAUTH_COOKIE)?.value ?? null,
    }, { nowMs, config });
    result = outcome.result;
    if (outcome.result === 'connected' && outcome.kind === 'customer') await afterGmailConnected(db, outcome, { nowMs });
  } catch {
    sanadLog.warn('gmail:oauth', 'callback_failed');
  }
  const res = NextResponse.redirect(new URL(gmailCallbackPath(kind, result), config.publicOrigin), 303);
  res.cookies.set(OAUTH_COOKIE, '', { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 0 });
  res.headers.set('referrer-policy', 'no-referrer');
  res.headers.set('cache-control', 'no-store');
  return res;
}
