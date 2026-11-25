import type { Metadata } from 'next';
import { contactEmail, PublicShell, Section } from '../layout-bits';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Privacy policy — Sanad by CVeeez', description: 'How Sanad by CVeeez handles your data and your Google account.' };
const UPDATED = '2026-11-24';

export default function SanadPrivacyPage() {
  const email = contactEmail();
  return (
    <PublicShell>
      <Section dir="ltr" title="Privacy policy">
        <p className="text-sm text-muted-foreground">Last updated {UPDATED}. Sanad is operated by CVeeez, Egypt.</p>
        <h3 className="font-semibold">What we collect</h3>
        <ul className="list-disc space-y-1 pl-5">
          <li>Your WhatsApp conversation with Sanad, including the CV and files you send and your answers about the jobs you want.</li>
          <li>The jobs we found for you, the applications you approved, and their outcomes.</li>
          <li>If you connect Gmail: your Google account email address and an OAuth refresh token for the <code>gmail.send</code> permission.</li>
        </ul>
        <h3 className="font-semibold">How we use your Google user data</h3>
        <ul className="list-disc space-y-1 pl-5">
          <li>The refresh token is used only to send job applications through the Gmail API: applications you approved, or that autopilot sends after you switched it on. Each one goes to the employer address shown in the job post, with your CV attached.</li>
          <li>Your email address is used to show you which account is connected.</li>
          <li>Sanad cannot read, search, delete or modify your email. It requests no other Google permission.</li>
          <li>Your Google user data is never sold, never used for advertising, never used to train AI models, and never sent to an AI provider.</li>
        </ul>
        <p><b>Limited Use.</b> Sanad&apos;s use and transfer to any other app of information received from Google APIs will adhere to the{' '}
          <a className="underline" href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>
        <h3 className="font-semibold">How we protect it</h3>
        <ul className="list-disc space-y-1 pl-5">
          <li>The refresh token is encrypted with AES-256-GCM. Its key is itself encrypted by Google Cloud KMS, and every decryption is logged.</li>
          <li>Data is stored in Google Cloud Firestore and in private Cloudflare R2 storage. Files are reachable only through short-lived signed links.</li>
          <li>Only a small staff team can access customer data, for support and quality review.</li>
        </ul>
        <h3 className="font-semibold">Other processors</h3>
        <p>To read your CV and tailor it, Sanad uses AI providers whose terms forbid training on your data: Anthropic, paid Google Gemini, and Groq for voice notes. They receive CV and job text only, never your Google token or Gmail data.</p>
        <h3 className="font-semibold">Retention and deletion</h3>
        <ul className="list-disc space-y-1 pl-5">
          <li>Send «افصل الإيميل» on WhatsApp, or remove Sanad at <a className="underline" href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a>: we revoke the token at Google and delete it.</li>
          <li>Send «امسح بياناتي»: access stops at once and your data is deleted within 30 days. Only a record without personal data (hashed identifiers) is kept as proof.</li>
          <li>If you never subscribe, your data is deleted 90 days after your last message.</li>
          <li>Emails already sent stay in your own Sent folder; we cannot delete them.</li>
        </ul>
        <h3 className="font-semibold">Contact</h3>
        <p>{email ? <>Email <a className="underline" href={`mailto:${email}`}>{email}</a>, or message Sanad on WhatsApp.</> : <>Message Sanad on WhatsApp.</>}</p>
      </Section>
      <Section dir="rtl" title="سياسة الخصوصية (ملخص)">
        <ul className="list-disc space-y-1 pr-5">
          <li>بنجمع: محادثتك مع سند والـ CV والملفات اللي بتبعتها، والوظايف وطلبات التقديم اللي وافقت عليها، ولو ربطت Gmail: عنوان إيميلك وتصريح الإرسال (gmail.send).</li>
          <li>تصريح Gmail بيُستخدم لإرسال طلبات التقديم اللي وافقت عليها بس. مش بنقرا إيميلاتك ولا بنمسح ولا بنعدّل حاجة، ومش بنبيع بياناتك ولا بنستخدمها في إعلانات أو تدريب ذكاء اصطناعي.</li>
          <li>التصريح متشفّر (AES-256-GCM) ومفتاحه متشفّر بـ Google Cloud KMS.</li>
          <li>«افصل الإيميل»: بنلغي التصريح عند Google ونمسحه. «امسح بياناتي»: الوصول بيقف فوراً والبيانات بتتمسح خلال 30 يوم. لو ما اشتركتش، بياناتك بتتمسح بعد 90 يوم من آخر رسالة.</li>
          <li>الإيميلات اللي اتبعتت بتفضل في «المرسل» عندك.</li>
        </ul>
      </Section>
    </PublicShell>
  );
}
