import type { Metadata } from 'next';
import { contactEmail, PublicShell, Section } from '../layout-bits';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Privacy policy — Sanad by CVeeez', description: 'How Sanad by CVeeez handles your data and your Google account.' };
const UPDATED = '2026-12-26';

export default function SanadPrivacyPage() {
  const email = contactEmail();
  return (
    <PublicShell>
      <p dir="rtl" lang="ar"><a className="font-semibold underline" href="#ar">اقرا سياسة الخصوصية بالعربي</a></p>
      <Section dir="ltr" title="Privacy policy">
        <p className="text-sm text-muted-foreground">Last updated {UPDATED}. Sanad is operated by CVeeez, Egypt.</p>
        <h3 className="font-semibold">What we collect</h3>
        <ul className="list-disc space-y-1 pl-5">
          <li>Your WhatsApp conversation with Sanad, including the CV and files you send and your answers about the jobs you want.</li>
          <li>The jobs we found for you, the applications you approved, and their outcomes.</li>
          <li>If you connect Gmail: your Google account email address, keyed hashes of that address and your Google account identifier (the identifier itself is not stored), and an encrypted OAuth refresh token. We also store the granted scopes, connection status and generation, connection/update/end times, and operational reason and reconnection/health flags.</li>
        </ul>
        <h3 className="font-semibold">How we use your Google user data</h3>
        <ul className="list-disc space-y-1 pl-5">
          <li>The refresh token is used only to send job applications through the Gmail API: applications you approved on WhatsApp. Each one goes to the employer address shown in the job post, with your CV attached.</li>
          <li>Your email address is used to show you which account is connected. The hashed account identifier distinguishes grants and prevents revoking a Google grant still used by another connection. The refresh token is used with Google to obtain temporary access tokens; it is never sent to employers.</li>
          <li>Sanad requests only openid, userinfo.email and gmail.send. Inbox content, contacts, labels and settings are never accessed. Sanad cannot read, search, delete or modify your email.</li>
          <li>Google user data is not shared or sold, used for advertising, or sent to AI providers. No Google user data is used to develop, improve or train AI/ML models.</li>
        </ul>
        <p>Application content and the sender address are transferred only to the employer address published in the job post for receiving applications, after you approve that job on WhatsApp. In the Google reviewer demo, the synthetic sample goes only to the connected account’s own address. There is no recipient input.</p>
        <p><b>Limited Use.</b> Sanad&apos;s use and transfer to any other app of information received from Google APIs will adhere to the{' '}
          <a className="underline" href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>
        <h3 className="font-semibold">Sharing with hiring companies (third parties)</h3>
        <p>This applies only if you agreed to a consent question that names hiring companies. If you agreed before that question was introduced, your data is used for your own job search only.</p>
        <ul className="list-disc space-y-1 pl-5">
          <li><b>What a company receives:</b> your name, phone number, CV, field, experience, skills, certificates, education, languages, city, military-service status, when you can start, and the salary you asked for. Your WhatsApp conversation is not sent.</li>
          <li><b>Who receives it:</b> companies and employers looking for staff in a field like yours. Our staff choose the people for each request, and we record which company received whose details and when. Once a company has your details, it is responsible for how it uses them.</li>
          <li><b>On cveeez.net:</b> a short summary may appear without your name, phone number, city or current employer: your field, job title, a range for your years of experience, governorate, main skills and certificates. A company that is interested asks us, and we reply to it.</li>
          <li><b>Cost:</b> being introduced to a company is free for you. The company may pay CVeeez for the service.</li>
          <li><b>Stopping it:</b> tell Sanad on WhatsApp, for example «ماتبعتوش ملفي لشركات». Sharing stops and your job search continues. «وقف» and «امسح بياناتي» stop it too.</li>
          <li>Details already sent to a company stay with that company. Message us and we will tell you which companies received yours.</li>
          <li>Google user data, including your connected Gmail address, is never part of this.</li>
        </ul>
        <h3 className="font-semibold">How we protect it</h3>
        <ul className="list-disc space-y-1 pl-5">
          <li>The refresh token is encrypted with AES-256-GCM. Its key is itself encrypted by Google Cloud KMS, and every decryption is logged.</li>
          <li>Data is stored in Google Cloud Firestore and in private Cloudflare R2 storage. Files are reachable only through short-lived signed links.</li>
          <li>Only a small staff team can access customer data, for support, quality review and, if you agreed, matching you with hiring companies. Staff never see the OAuth token; it is decrypted only by the service for Google API calls. Google API requests use HTTPS.</li>
        </ul>
        <h3 className="font-semibold">Other processors</h3>
        <p>To understand your messages, answer you, read your CV and tailor it, Sanad uses AI providers whose terms forbid training on your data: Anthropic, paid Google Gemini, and Groq for voice notes. They never receive your Google token or Gmail data.</p>
        <ul className="list-disc space-y-1 pl-5">
          <li><b>From your first message:</b> Sanad&apos;s first message says that it reads your messages with AI. Anthropic receives the messages you type, the last lines of the chat, and short notes about the job you want. We remove phone numbers, email addresses and links first. The notes and the last lines stay in your Sanad file and are deleted with it. If you send a voice note, the recording goes to Groq to be turned into text, and we then read that text like any message you typed.</li>
          <li><b>After you agree to the analysis:</b> the providers above also receive your messages, your CV, your voice notes and job text.</li>
          <li><b>Stopping it:</b> tell Sanad «مش عايز ذكاء اصطناعي» on WhatsApp. It stops reading your messages with AI, empties those notes, and keeps answering you with fixed replies.</li>
        </ul>
        <h3 className="font-semibold">Retention and deletion</h3>
        <ul className="list-disc space-y-1 pl-5">
          <li>Send «افصل الإيميل» on WhatsApp, or remove Sanad at <a className="underline" href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a>: we revoke the token at Google and delete the encrypted token and stored Gmail address. If Google or the encryption service is temporarily unavailable, sending stops and revocation is retried before that encrypted copy is deleted. If you remove access directly at Google, the token is deleted when Sanad detects the revocation; the address remains until you disconnect in Sanad or your data is purged.</li>
          <li>Send «امسح بياناتي»: access stops at once and your customer content is deleted from live systems within 30 days. The stored Gmail address is cleared on completed disconnect or erasure; keyed account/address hashes and operational connection proof remain. Per-application send logs (application and owner IDs, recipient domain, send status, times and Gmail message ID) and application ledger records are retained for operational proof and accounting; they contain no CV or email body and have no automatic expiry. Backup copies expire within 30 days after live-system deletion (up to 60 days after an erasure request).</li>
          <li>If you never subscribe, your data is deleted 90 days after your last message.</li>
          <li>The record of which company received whose details is kept after deletion. It holds internal IDs, the company, the job title and the time, and no name, phone number or CV.</li>
          <li>Emails already sent stay in your own Sent folder; we cannot delete them.</li>
        </ul>
        <h3 className="font-semibold">Contact</h3>
        <p>{email ? <>Email <a className="underline" href={`mailto:${email}`}>{email}</a>, or message Sanad on WhatsApp.</> : <>Message Sanad on WhatsApp.</>}</p>
      </Section>
      <Section id="ar" dir="rtl" title="سياسة الخصوصية (ملخص)">
        <ul className="list-disc space-y-1 pr-5">
          <li>بنجمع محادثتك والـ CV والملفات اللي بتبعتها والوظايف وطلبات التقديم ونتايجها. لو ربطت Gmail بنحفظ عنوان حساب Google، وبصمات تجزئة بمفتاح سري للعنوان ولمعرّف حساب Google (المعرّف نفسه مش بيتخزن)، ورمز تجديد OAuth متشفّر، والصلاحيات وحالة الربط وإصداره وأوقات الربط والتحديث والانتهاء وأسباب تشغيلية وعلامات إعادة الربط وصحة الاتصال.</li>
          <li>رمز التجديد بيُستخدم مع Google للحصول على رموز وصول مؤقتة لإرسال طلبات التقديم اللي وافقت عليها على واتساب، أو التقديم التلقائي بعد ما تشغّله بنفسك. المحتوى وعنوان المُرسل بيروحوا بس لعنوان صاحب العمل المنشور لاستلام الطلبات. في تجربة مراجع Google، العينة الصناعية بتروح لنفس الحساب المربوط فقط، ومن غير اختيار مستلم. الرمز مش بيتبعت لصاحب العمل. الإيميل بيظهرلك الحساب المربوط، وبصمة المعرّف بتميّز التصاريح وبتمنع إلغاء تصريح حساب لسه مستخدم في ربط تاني.</li>
          <li>بنطلب openid وuserinfo.email وgmail.send فقط. مش بنوصل لمحتوى الوارد أو جهات الاتصال أو التصنيفات أو الإعدادات، ومش بنقرا أو نبحث أو نمسح أو نعدّل إيميلاتك. بيانات Google مش بتتشارك أو تتباع أو تتبعت لمزوّدي الذكاء الاصطناعي أو تُستخدم في إعلانات. لا تُستخدم أي بيانات مستخدم من Google لتطوير نماذج الذكاء الاصطناعي أو تعلّم الآلة أو تحسينها أو تدريبها.</li>
          <li><b>مشاركة بياناتك مع شركات بتوظّف (طرف تالت):</b> ده بس لو وافقت على سؤال الموافقة اللي مذكور فيه الشركات. لو وافقت قبل كده، بياناتك للبحث عن شغل ليك بس.
            <ul className="list-disc space-y-1 pr-5">
              <li>اللي بيوصل للشركة: اسمك ورقمك والـ CV ومجالك وخبرتك ومهاراتك وشهاداتك ومؤهلك ولغاتك ومدينتك وموقفك من التجنيد وتقدر تبدأ إمتى والمرتب اللي طلبته. محادثتك على واتساب مش بتتبعت.</li>
              <li>بيوصل لمين: شركات وأصحاب شغل بيدوّروا على حد في مجالك. فريقنا بيختار الناس لكل طلب، وبنسجّل بيانات مين راحت لأنهي شركة وإمتى. بعد ما البيانات توصل للشركة، هي المسؤولة عن استخدامها.</li>
              <li>على موقع cveeez.net: ممكن يظهر ملخص من غير اسمك ورقمك ومدينتك وشركتك الحالية: مجالك ووظيفتك ومدة خبرتك بالتقريب ومحافظتك وأهم مهاراتك وشهاداتك. الشركة المهتمة بتكلمنا إحنا، وإحنا بنرد عليها.</li>
              <li>الترشيح مجاني ليك، والشركة ممكن تدفع لـ CVeeez مقابل الخدمة.</li>
              <li>عايز توقفها؟ قول لسند على واتساب، مثلاً «ماتبعتوش ملفي لشركات»: المشاركة بتقف والبحث عن شغل ليك بيكمّل. «وقف» و«امسح بياناتي» بيوقفوها كمان.</li>
              <li>اللي اتبعت لشركة قبل كده بيفضل عندها. كلّمنا ونقولك بياناتك راحت لأنهي شركات. السجل ده بيفضل بعد المسح، وفيه أرقام داخلية واسم الشركة والوظيفة والوقت، من غير اسمك ورقمك والـ CV.</li>
              <li>بيانات Google، ومنها عنوان Gmail المربوط، عمرها ما بتكون جزء من المشاركة دي.</li>
            </ul>
          </li>
          <li>«افصل الإيميل»: بنلغي التصريح عند Google ونمسح الرمز المتشفّر وعنوان Gmail. لو Google أو خدمة التشفير مش متاحين، الإرسال بيقف وبنعيد محاولة الإلغاء قبل مسح النسخة المتشفّرة. لو شلت الصلاحية من Google مباشرة، بنمسح الرمز لما نكتشف الإلغاء؛ العنوان بيفضل لحد الفصل من سند أو مسح بياناتك. «امسح بياناتي»: الوصول بيقف فوراً ومحتوى بياناتك بيتحذف من الأنظمة الحية خلال 30 يوم. بصمات الحساب والعنوان وإثبات الربط التشغيلي بتفضل. سجل كل إرسال (معرّفات الطلب والمالك، نطاق المستلم، الحالة والأوقات ومعرّف رسالة Gmail) وسجلات التقديم بتفضل للإثبات التشغيلي والمحاسبة من غير CV أو نص الإيميل ومن غير انتهاء تلقائي. النسخ الاحتياطية بتنتهي خلال 30 يوم بعد الحذف من الأنظمة الحية (بحد أقصى 60 يوم بعد طلب المسح). لو ما اشتركتش، بياناتك بتتمسح بعد 90 يوم من آخر رسالة.</li>
          <li>الرمز متشفّر بـ AES-256-GCM ومفتاحه متشفّر بـ Google Cloud KMS وكل فك تشفير بيتسجل. طلبات Google عبر HTTPS. الموظفين مش بيشوفوا الرمز. البيانات في Google Cloud Firestore والملفات في Cloudflare R2 خاص بروابط مؤقتة؛ فريق صغير عنده وصول لدعم العملاء ومراجعة الجودة، ولو وافقت، لترشيحك لشركات بتوظّف.</li>
          <li>عشان نفهم رسايلك ونرد عليك ونقرا الـ CV ونفصّله بنستخدم Anthropic وGoogle Gemini المدفوع وGroq للملاحظات الصوتية بشروط تمنع التدريب على بياناتك، ومش بياخدوا رمز Google أو بيانات Gmail.
            <ul className="list-disc space-y-1 pr-5">
              <li>من أول رسالة: سند بيقولك في أول رسالة إنه بيقرا رسايلك بالذكاء الاصطناعي. Anthropic بتاخد الرسايل اللي بتكتبها وآخر سطور المحادثة وملاحظات قصيرة عن الشغل اللي عايزه، بعد ما نشيل منها أرقام التليفونات والإيميلات واللينكات. الملاحظات والسطور دي بتفضل في ملفك عند سند وبتتمسح معاه. ولو بعتّ فويس، التسجيل بيروح لـGroq عشان يتحوّل لكلام مكتوب، وبعدها بنقرا الكلام ده زي أي رسالة كتبتها.</li>
              <li>بعد ما توافق على التحليل: المزوّدين دول بياخدوا كمان رسايلك والـ CV والملاحظات الصوتية ونص الوظيفة.</li>
              <li>عايز توقفها؟ اكتب لسند «مش عايز ذكاء اصطناعي»: مش هيقرا رسايلك بالذكاء الاصطناعي، وهيمسح الملاحظات دي، وهيكمّل معاك بردود جاهزة.</li>
            </ul>
          </li>
          <li>استخدام سند ونقل المعلومات الواردة من Google APIs ملتزم بسياسة بيانات مستخدمي خدمات Google API، بما فيها متطلبات Limited Use.</li>
          <li>الإيميلات اللي اتبعتت بتفضل في «المرسل» عندك.</li>
        </ul>
      </Section>
    </PublicShell>
  );
}
