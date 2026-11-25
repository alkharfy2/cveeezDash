import type { Metadata } from 'next';
import { PublicShell, Section } from '../layout-bits';

export const metadata: Metadata = { title: 'Terms of service — Sanad by CVeeez' };

export default function SanadTermsPage() {
  return (
    <PublicShell>
      <Section dir="ltr" title="Terms of service">
        <ul className="list-disc space-y-1 pl-5">
          <li>Sanad is a paid job-search assistant on WhatsApp by CVeeez. It finds jobs, tailors your CV to each one, and sends the applications you approve.</li>
          <li>Sanad applies by email only to jobs whose post shows an apply address, and only from your own Gmail after you connect it. For other jobs it sends you the file and the link, and you apply yourself.</li>
          <li>Your CV is built from your own information. Sanad does not invent experience, degrees or skills; you approve your CV before any application.</li>
          <li>Sanad does not guarantee interviews or a job. Plan guarantees, where offered, are stated in the plan you buy.</li>
          <li>You can stop at any time («وقف»), disconnect Gmail («افصل الإيميل»), or ask for deletion («امسح بياناتي»). See the <a className="underline" href="/privacy">privacy policy</a>.</li>
          <li>Do not use Sanad to send anything other than your own job applications.</li>
        </ul>
      </Section>
      <Section dir="rtl" title="الشروط (ملخص)">
        <ul className="list-disc space-y-1 pr-5">
          <li>سند خدمة مدفوعة من CVeeez على واتساب: بيدوّر على وظايف، ويفصّل الـ CV لكل وظيفة، ويبعت طلبات التقديم اللي توافق عليها.</li>
          <li>سند بيقدّم بالإيميل بس على الوظايف اللي فيها إيميل تقديم، ومن Gmail بتاعك بعد ما تربطه. غير كده بيبعتلك الملف واللينك.</li>
          <li>الـ CV من بياناتك انت بس، ومش بنضيف خبرات أو شهادات. سند مش بيضمن مقابلة أو وظيفة إلا الضمان المكتوب في الباقة.</li>
          <li>تقدر توقف («وقف») أو تفصل الإيميل («افصل الإيميل») أو تطلب مسح بياناتك («امسح بياناتي») في أي وقت.</li>
        </ul>
      </Section>
    </PublicShell>
  );
}
