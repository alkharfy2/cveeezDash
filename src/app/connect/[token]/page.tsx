import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { getAdminDb } from '@/lib/firebase-admin';
import { resolveSanadRuntime } from '@/lib/sanad/config';
import { readGmailConfig } from '@/lib/sanad/gmail/config';
import { browserContext, inspectConnectLink } from '@/lib/sanad/gmail/oauth';
import { sanadLog } from '@/lib/sanad/redact';
import { CopyLinkButton } from './copy-link';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const metadata: Metadata = {
  title: 'ربط Gmail مع سند', description: 'Sanad by CVeeez',
  // strict-origin, not no-referrer: no-referrer turns the form POST's Origin into `null` (start
  // route refused it); strict-origin still never sends the token-bearing path in a Referer.
  robots: { index: false, follow: false }, referrer: 'strict-origin',
};

const box = 'mx-auto w-full max-w-[560px] space-y-5 px-4 py-8 text-right leading-relaxed sm:py-12';

/** GET has no side effect (link previews fetch it); the flow starts only from the form POST. */
export default async function ConnectPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const config = readGmailConfig();
  if (!resolveSanadRuntime(process.env, null).enabled || !config) notFound();
  let link = null;
  try { link = await inspectConnectLink(getAdminDb(), token, { nowMs: Date.now() }); }
  catch { sanadLog.warn('gmail:connect', 'connect_page_unavailable'); }
  if (!link) {
    return <main dir="rtl" className={box}>
      <h1 className="text-2xl font-bold">اللينك ده خلص</h1>
      <p>اللينك بيشتغل 24 ساعة ولمرة واحدة. ابعت «اربط الإيميل» على واتساب سند وهيوصلك لينك جديد.</p>
    </main>;
  }
  const h = await headers(), browser = browserContext(h.get('user-agent'));
  const url = `${config.publicOrigin}/connect/${token}`;
  if (link.kind === 'reviewer') {
    return <main dir="ltr" lang="en" className="mx-auto w-full max-w-[560px] space-y-5 px-4 py-8 leading-relaxed">
      <h1 className="text-2xl font-bold">Connect Gmail — Sanad by CVeeez</h1>
      <p>This reviewer demo uses the same Gmail integration as Sanad’s WhatsApp service. Grant openid, your email address (userinfo.email), and gmail.send. Expand every requested permission on Google’s consent screen.</p>
      <p>Sanad can send email only. It cannot access inbox content, contacts, labels or settings. The sample will go only to your own connected address. Disconnect from the reviewer page afterwards.</p>
      {browser.embedded ? <p>Please reopen your reviewer link in Chrome or Safari to continue.</p> : <>
        {!config.appVerified && <p>While verification is pending, Google may show an unverified-app screen. If displayed, choose Advanced, then Go to Sanad to continue.</p>}
        <form method="post" action="/api/sanad/oauth/start">
          <input type="hidden" name="token" value={token} />
          <button className="rounded-md border px-5 py-3 font-semibold" type="submit">Continue to Google</button>
        </form>
      </>}
      <p><a className="underline" href="/google-review/demo">Return to reviewer demo</a> · <a className="underline" href="/privacy">Privacy policy</a></p>
    </main>;
  }
  if (browser.embedded) {
    const intent = `intent://${url.replace(/^https?:\/\//, '')}#Intent;scheme=${url.startsWith('https') ? 'https' : 'http'};package=com.android.chrome;end`;
    return <main dir="rtl" className={box}>
      <h1 className="text-2xl font-bold">افتح اللينك في المتصفح</h1>
      <p>Google مش بيسمح بربط الحساب من جوه التطبيق ده. افتح نفس اللينك في {browser.platform === 'ios' ? 'Safari' : 'Chrome'}:</p>
      {browser.platform === 'android'
        ? <a href={intent} className="inline-block rounded-md bg-primary px-5 py-3 font-semibold text-primary-foreground">افتح في Chrome</a>
        : <p>اضغط على علامة ⋯ أو «مشاركة» فوق، واختار «فتح في Safari» أو «Open in browser».</p>}
      <CopyLinkButton url={url} />
    </main>;
  }
  return (
    <main dir="rtl" className={box}>
      <header className="space-y-2">
        <p className="text-sm font-medium text-muted-foreground">Sanad by CVeeez</p>
        <h1 className="text-2xl font-bold">اربط Gmail بتاعك مع سند</h1>
      </header>
      <ul className="list-disc space-y-2 pr-5">
        <li>سند هيبعت من إيميلك طلبات التقديم اللي انت توافق عليها، ومعاها الـ CV المفصّل للوظيفة.</li>
        <li>بنطلب صلاحية <b>الإرسال بس</b>. مش بنقدر نقرا إيميلاتك ولا نمسح أي حاجة.</li>
        <li>كل إيميل بيتبعت بيبان عندك في «المرسل».</li>
        <li>تقدر تفصل في أي وقت: ابعت «افصل الإيميل» على واتساب.</li>
      </ul>
      {!config.appVerified && <aside className="space-y-2 rounded-md border p-4 text-sm">
        <p>Google ممكن يوريك شاشة بتقول إن التطبيق لسه مش متحقق منه. ده متوقع طول ما التطبيق تحت المراجعة.</p>
        <p>اضغط «Advanced / متقدم»، وبعدها «Go to … / الانتقال إلى …» عشان تكمّل الربط.</p>
        <p>الصلاحية للإرسال بس، وتقدر تلغيها في أي وقت من حسابك على Google.</p>
      </aside>}
      <form method="post" action="/api/sanad/oauth/start">
        <input type="hidden" name="token" value={token} />
        <button type="submit" className="w-full rounded-md bg-primary px-5 py-3 font-semibold text-primary-foreground">ربط Gmail</button>
      </form>
      <p className="text-xs text-muted-foreground">
        هتنتقل لصفحة Google. علّم على كل الصلاحيات اللي ظاهرة (إرسال الإيميل). <a className="underline" href="/privacy">سياسة الخصوصية</a>
      </p>
    </main>
  );
}
