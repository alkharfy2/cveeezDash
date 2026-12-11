import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { readGmailConfig, sameOriginForm } from '@/lib/sanad/gmail/config';
import { issueConnectLink, revokeGmail } from '@/lib/sanad/gmail/oauth';
import { readReviewerSession, reviewerOwnerId, REVIEWER_COOKIE, REVIEWER_DEMO_PATH } from '@/lib/sanad/gmail/reviewer-access';
import { reviewerCapacity, reviewerSend } from '@/lib/sanad/gmail/reviewer';
import { readSanadRuntimeFresh } from '@/lib/sanad/config';
import { sanadLog } from '@/lib/sanad/redact';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export async function POST(req: NextRequest) {
  const config = readGmailConfig();
  const missing = () => new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  if (!config || !sameOriginForm(req.headers, new URL(config.publicOrigin))) return missing();
  const back = (r: string) => {
    const res = NextResponse.redirect(new URL(`${REVIEWER_DEMO_PATH}?r=${r}`, config.publicOrigin), 303);
    res.headers.set('cache-control', 'no-store'); res.headers.set('referrer-policy', 'no-referrer'); return res;
  };
  try {
    const db = getAdminDb(), nowMs = Date.now(), id = req.cookies.get(REVIEWER_COOKIE)?.value;
    if (!id || !await readReviewerSession(db, id, nowMs)) return missing();
    const owner = reviewerOwnerId(id)!;
    const form = await req.formData(), action = form.get('action');
    if ([...form.keys()].some(k => k !== 'action')) return missing();
    // Disconnect remains available even during a runtime kill.
    if (action === 'disconnect') return back(await revokeGmail(db, owner, { config, nowMs, reason: 'reviewer' }));
    const r = await readSanadRuntimeFresh(process.env, db);
    if (!r.enabled || r.killed) return back('unavailable');
    if (action === 'connect') {
      if (!await reviewerCapacity(db, owner)) return back('busy');
      const url = await issueConnectLink(db, owner, { config, nowMs });
      if (!url) return back('unavailable');
      const res = NextResponse.redirect(url, 303);
      res.headers.set('cache-control', 'no-store'); res.headers.set('referrer-policy', 'no-referrer'); return res;
    }
    if (action === 'send') {
      const outcome = await reviewerSend(db, id, { config, nowMs });
      return back(outcome.status === 'sent' ? 'sent' : outcome.status === 'ambiguous' ? 'ambiguous' : outcome.code === 'daily_limit' ? 'daily_limit' : 'send_failed');
    }
    return missing();
  } catch { sanadLog.warn('gmail:reviewer', 'action_failed'); return back('error'); }
}
