import type { Metadata } from 'next';
import { PublicShell, Section } from './layout-bits';

export const metadata: Metadata = {
  title: 'Sanad by CVeeez — job applications sent from your own Gmail',
  description: 'Sanad finds suitable jobs every day, tailors your CV to each one, and sends the applications you approve from your own Gmail.',
};

export default function SanadHomePage() {
  return (
    <PublicShell>
      <Section dir="rtl" title="سند: بندوّرلك على شغل كل يوم">
        <p>سند خدمة من CVeeez على واتساب. كل يوم شغل بيدوّر على وظايف مناسبة ليك، ويفصّل الـ CV بتاعك لكل وظيفة، ويبعتلك القائمة.</p>
        <ul className="list-disc space-y-1 pr-5">
          <li>الوظايف اللي التقديم عليها بالإيميل: سند بيبعت الطلب من Gmail بتاعك، ومعاه الـ CV المفصّل، بعد ما توافق.</li>
          <li>الوظايف اللي على المواقع: سند بيبعتلك الملف واللينك وانت تقدّم بنفسك.</li>
        </ul>
        <h3 className="font-semibold">إزاي بنستخدم Gmail</h3>
        <ul className="list-disc space-y-1 pr-5">
          <li>بنطلب صلاحية <b>إرسال الإيميل بس</b> (gmail.send) وعنوان إيميلك. مش بنقرا إيميلاتك ولا بنمسح ولا بنعدّل أي حاجة.</li>
          <li>كل إيميل بيتبعت هو طلب تقديم انت وافقت عليه (أو التقديم التلقائي اللي انت شغّلته بنفسك)، وبيبان عندك في «المرسل».</li>
          <li>تقدر تفصل في أي وقت: ابعت «افصل الإيميل» على واتساب، أو شيل الصلاحية من حساب Google بتاعك.</li>
        </ul>
      </Section>
      <Section dir="ltr" title="Sanad: a daily job search on WhatsApp">
        <p>Sanad is a CVeeez service on WhatsApp. Every working day it looks for jobs that match you, tailors your CV to each one, and sends you the list.</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>Jobs that take applications by email: Sanad sends the application from <b>your own Gmail</b>, with the tailored CV attached, after you approve it.</li>
          <li>Jobs on websites: Sanad sends you the file and the link, and you apply yourself.</li>
        </ul>
        <h3 className="font-semibold">How Sanad uses Gmail</h3>
        <ul className="list-disc space-y-1 pl-5">
          <li>Sanad requests only the permission to <b>send email</b> (<code>gmail.send</code>) and your email address (<code>openid</code>, <code>email</code>). It cannot read, delete or change any of your email.</li>
          <li>Every email is a job application you approved (or that autopilot sends after you switched it on), and it appears in your Sent folder.</li>
          <li>You can disconnect at any time: send «افصل الإيميل» on WhatsApp, or remove Sanad at <a className="underline" href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a>.</li>
        </ul>
        <p><a className="underline" href="/privacy">Privacy policy</a> · <a className="underline" href="/terms">Terms of service</a></p>
      </Section>
    </PublicShell>
  );
}
