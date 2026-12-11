import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { getAdminDb } from '@/lib/firebase-admin';
import { readGmailToken } from '@/lib/sanad/gmail/oauth';
import { readReviewerSession, reviewerOwnerId, REVIEWER_COOKIE } from '@/lib/sanad/gmail/reviewer-access';
import { PublicShell, Section } from '../layout-bits';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const metadata: Metadata = { title: 'Google review demo — Sanad by CVeeez', robots: { index: false, follow: false }, referrer: 'no-referrer' };
const MESSAGES: Record<string, string> = {
  connected: 'Gmail connected. Your connected account is shown below.', sent: 'Sample sent. Open Gmail → Sent to inspect the email and attached sample CV.',
  revoked: 'Disconnected. The local token and stored Gmail address have been deleted.', none: 'No Gmail account is connected.',
  pending: 'Disconnected from sending. Revocation is pending; the encrypted token will be deleted after Google confirms. Please try Disconnect again later.',
  busy: 'Busy, try later. Three reviewer accounts are already connected.', daily_limit: 'Daily demo limit reached: 5 attempts per session and 20 across all reviewer sessions per Cairo day.',
  ambiguous: 'Delivery could not be confirmed. Check Gmail Sent before trying again.', send_failed: 'The sample could not be sent. Check the connection and try again later.',
  denied: 'Google consent was cancelled.', scope: 'Please grant all three requested permissions.', expired: 'The connect link expired. Try Connect again.',
  invalid: 'The connection could not be completed. Try Connect again.', error: 'The service is temporarily unavailable. Try again later.', unavailable: 'The service is temporarily unavailable. Try again later.',
};
export default async function GoogleReviewPage({ searchParams }: { searchParams: Promise<{ r?: string }> }) {
  const db = getAdminDb(), id = (await cookies()).get(REVIEWER_COOKIE)?.value;
  if (!id || !await readReviewerSession(db, id, Date.now())) notFound();
  const token = await readGmailToken(db, reviewerOwnerId(id)!), connected = token?.status === 'connected';
  const { r } = await searchParams;
  return <PublicShell><Section dir="ltr" title="Google OAuth review demo">
    <p>Sanad by CVeeez is a job-application assistant. Real customers reach Sanad on WhatsApp after subscribing and giving consent. This page exercises the same Gmail OAuth and sending integration inside the production app, using a synthetic sample only. No payment or phone verification is needed.</p>
    <p dir="rtl" lang="ar">دي صفحة تجربة لمراجع Google: ربط Gmail، إرسال طلب تجريبي لنفس الحساب، ثم فصل الربط، من غير اشتراك أو رقم تليفون.</p>
    <ol className="list-decimal space-y-2 pl-5">
      <li><b>Connect:</b> grant only openid, your email address (userinfo.email), and gmail.send. Expand every permission on Google’s consent screen. Returning here shows the connected address, demonstrating account identification.</li>
      <li><b>Send sample:</b> send a sample cover letter and synthetic CV PDF from your connected Gmail to that same address. Open Gmail Sent yourself to see the message and attachment. Sanad does not read your mailbox.</li>
      <li><b>Disconnect:</b> revoke access and delete the token. Check your Google account permissions afterwards.</li>
    </ol>
    <p>Account: <b>{connected ? token.email : 'Disconnected'}</b></p>
    {r && MESSAGES[r] && <p role="status" className="rounded-md border p-3">{MESSAGES[r]}</p>}
    <form action="/api/sanad/google-review" method="post" className="flex flex-wrap gap-3">
      <button className="rounded-md border px-4 py-2" name="action" value="connect">1. Connect Gmail</button>
      <button className="rounded-md border px-4 py-2 disabled:opacity-50" disabled={!connected} name="action" value="send">2. Send sample application</button>
      <button className="rounded-md border px-4 py-2 disabled:opacity-50" disabled={!token || token.status === 'revoked'} name="action" value="disconnect">3. Disconnect</button>
    </form>
    <p>No recipient can be entered or changed. Maximum 5 attempts per session per Cairo day and 20 across this demo. Reviewer grants older than 24 hours are revoked by the daily cleanup.</p>
    <p><a className="underline" href="https://mail.google.com/mail/u/0/#sent" target="_blank" rel="noreferrer">Open Gmail Sent</a> · <a className="underline" href="https://myaccount.google.com/permissions" target="_blank" rel="noreferrer">Google account permissions</a></p>
  </Section></PublicShell>;
}
