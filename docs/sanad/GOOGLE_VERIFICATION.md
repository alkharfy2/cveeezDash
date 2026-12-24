# سند — متابعة تحقق Google OAuth

المشروع: `cveeez-sanad`. لا يُحفظ أي مفتاح مراجع حقيقي في المستودع أو الفيديو العام. الفيديو Unlisted؛ أخفِ قيمة `k` عند تصوير رابط الدخول.

> **الحالة: Google وافقت يوم 22 ديسمبر 2026** على `gmail.send` للمشروع. سقف الـ100 مستخدم وشاشة «التطبيق مش متحقق منه» اتشالوا. يوم 24 ديسمبر اتفعّل `SANAD_GMAIL_APP_VERIFIED=true` في الإنتاج واتقفل رابط المراجع.
>
> **مهم:** الموافقة على الإعداد الحالي بس. أي صلاحية جديدة أو تغيير في شاشة الموافقة (الاسم، اللوجو، الدومينات، روابط الخصوصية والشروط) محتاج طلب تحقق جديد. باقي الملف مرجع لو Google راجعت تاني.

## قائمة المتابعة

| البند | الحالة |
|---|---|
| الصفحة الرئيسية والهوية | وافقت Google يوم 9 ديسمبر 2026 |
| سياسة الخصوصية | ✅ ضمن الموافقة، 22 ديسمبر 2026 |
| صفحة المراجع | ✅ اتستخدمت؛ الرابط متقفل من 24 ديسمبر 2026 |
| وظائف التطبيق، الاستخدام المناسب للبيانات، الحد الأدنى للصلاحيات | ✅ وافقت Google يوم 22 ديسمبر 2026 |
| الفيديو | ✅ اتسجل واتبعت يوم 18 ديسمبر 2026 |

## تجهيز الدخول

الأدمن يفتح `/dashboard/sanad/gmail` ثم بطاقة «رابط مراجع Google»: إنشاء / تغيير الرابط، نسخ الرابط، أو تعطيله. API الأدمن يفحص إلغاء جلسة الموظف (`checkRevoked: true`). الرابط السري فقط يبدأ جلسة متصفح لمدة 24 ساعة؛ تغييره أو تعطيله يبطل الجلسات القديمة. لا ترسل المفتاح إلا في نموذج التحقق والرد الخاص على Google.

المسار العام: `https://sanad.cveeez.net/google-review?k=<secret>` ثم `/google-review/demo`. المسار الأخير محتاج cookie جلسة صالحة. لا يحتاج المراجع حساب موظف أو واتساب أو دفع أو تحقق هاتف. يحتاج حساب Google يستطيع منح الصلاحيات. لو مشروع Google ما زال Testing، أضف حساب المراجع إلى test users أو استخدم إعداد النشر المناسب قبل إرسال الدخول.

يلزم نشر قواعد Caddy مع التطبيق وإعادة تحميلها؛ بتسمح بالمسارات الجديدة وبتستثني الروابط الحساسة من access logs. يلزم إعداد Gmail/KMS ومفاتيح الروابط الموجودين بالفعل وتشغيل Sanad من غير kill. وضع customer dry و`SANAD_GMAIL_APP_VERIFIED` لا يمنعان إرسال العينة. الحد 3 حسابات مراجع مربوطة في نفس الوقت؛ عند الامتلاء تظهر Busy, try later. الحد 5 محاولات إرسال للجلسة في يوم القاهرة و20 إجمالاً. تنظيف المنح الأقدم من 24 ساعة يتم في cron المسح الحالي؛ الأخطاء المؤقتة تدخل إعادة محاولة الإلغاء المعتادة.

التجربة معزولة: لا اشتراكات أو محادثات أو رسائل واتساب أو سجلات تقديم عميل أو تخصيصات أو مبيعات أو مقاعد أو عدادات عملاء. عدادات المراجعين مستقلة. مستلم العينة هو عنوان المنحة فقط، مهما كانت قيمة المستلم في الرسالة الداخلية. ملف CV صناعي، من غير بيانات شخص حقيقي.

## سكريبت الفيديو على صفحة المراجع

1. افتح `https://sanad.cveeez.net` وورّي الدومين والهوية وروابط الخصوصية والشروط.
2. افتح `[reviewer link]` ثم ورّي صفحة Google OAuth review demo وشرح إن العملاء الحقيقيين بيستخدموا واتساب بعد الاشتراك والموافقة.
3. اضغط Connect Gmail؛ انتقل عبر صفحة الربط الموجودة. ورّي دومين Google وclient_id، واختار حساب التجربة. وسّع كل الصلاحيات، واضغط **Show all services** لو موجودة. ورّي `openid` و`userinfo.email` و`gmail.send` فقط ثم وافق.
4. بعد الرجوع لصفحة المراجع، ورّي عنوان Gmail المربوط: ده بيثبت تحديد الحساب وعرض الإيميل.
5. اضغط Send sample application: ده بيثبت `gmail.send`. المستلم هو نفس الحساب؛ لا يوجد حقل مستلم.
6. افتح Gmail لنفس الحساب، مجلد **Sent**، وافتح رسالة Sample job application والعينة PDF المرفقة. ورّي المُرسل والمستلم والموضوع والنص وملف Sanad-sample-CV.pdf.
7. ارجع واضغط Disconnect؛ ورّي حالة Disconnected. لو ظهر pending استنى نجاح الإلغاء وأعد المحاولة قبل إكمال الفيديو.
8. افتح `https://myaccount.google.com/permissions` وحدّث الصفحة وورّي إن Sanad اختفى. استخدم حساب تجربة مستقل غير مربوط بعميل أو موظف: Google يشارك التصريح لنفس الحساب، وسند يحافظ على أي ربط آخر مستخدم.

لا تدّعي إن سند بيقرأ Sent: المراجع هو اللي بيفتح Gmail. لا تصوير مفاتيح أو tokens أو authorization codes. لا تدّعي مراجعة بشرية لأول الطلبات: المراجعة البشرية مقفولة في الإنتاج.

## Reviewer access — English text for the form and reply

> Open [reviewer link] in a regular browser (Chrome or Safari). No payment, WhatsApp access, staff login or phone verification is required. Click Connect Gmail, continue on the connection page, select your Google account, expand all requested permissions (use Show all services if displayed), and grant them. You return to the reviewer page, which displays the connected address. Click Send sample application. The synthetic cover letter and CV PDF are sent from that Gmail account only to the same connected address; there is no recipient field. Open Gmail Sent to inspect the message and attachment. Return to the reviewer page and click Disconnect. Then open https://myaccount.google.com/permissions to confirm removal. If the page says Busy, try later, three reviewer accounts are already connected. The demo allows five attempts per browser session per Cairo day, twenty in total. Please use a dedicated test Google account that is not also connected to Sanad elsewhere.

## Reply draft to Google — English

Hello Google OAuth Verification Team,

Thank you for reviewing Sanad by CVeeez (project cveeez-sanad). Our homepage and branding were approved on December 9, 2026. Our privacy policy is under review. We have prepared the following information for the remaining checks:

1. **Scopes.** We request only `openid`, `https://www.googleapis.com/auth/userinfo.email` and `https://www.googleapis.com/auth/gmail.send`. OpenID identifies the connected account (we store the account identifier only as a keyed hash); userinfo.email lets us display and confirm the connected address. gmail.send sends the applications. We do not request profile or any read, contacts, labels or settings scope.

2. **Use case and safeguards.** Sanad is a job-application assistant on WhatsApp. It sends an application only to the employer address published in a job post for receiving applications, and only after the user approves that job on WhatsApp. Automatic sending occurs only if the user explicitly turns autopilot on. Limits are five applications per user per day, ten applications per employer inbox in seven days, and no re-application within sixty days. Sanad does not send marketing, cold outreach or warming emails. It does not read inbox content. Google user data is not sold, shared with AI providers, or used to develop, improve or train AI/ML models.

3. **Demo video.** [YouTube link]. It shows our domain, the reviewer page, the consent screen with every scope expanded, the connected address, a sample application sent through Gmail, the message and synthetic CV PDF in Gmail Sent, and disconnecting the app followed by removal in Google account permissions.

4. **Test access.** [reviewer link]. No payment or phone verification is needed. Open the link in Chrome or Safari; click Connect Gmail and grant all three permissions; confirm the connected address on return; click Send sample application; inspect the message and PDF in Gmail Sent; click Disconnect; and check https://myaccount.google.com/permissions. The page exercises the same Gmail integration in a staging-like, isolated path inside our production app. The reviewer sample is restricted to the connected account’s own address and uses no real candidate data. Customers normally receive a connect link through WhatsApp after subscribing and consenting. If all three reviewer slots are occupied, please try later. The sample allows five attempts per browser session per Cairo day, twenty across all reviewers.

5. **Privacy policy.** https://sanad.cveeez.net/privacy describes the Google data accessed, use and transfer, protection, and retention/deletion practices, with the Google API Services User Data Policy Limited Use statement.

6. **CASA.** CASA is not applicable to these scopes; we request gmail.send and no restricted Gmail scope.

Please let us know if you need any further information.

Thank you,
Sanad by CVeeez

## ملاحظات النشر والاحتفاظ

- استبدل `[reviewer link]` و`[YouTube link]` في الرد الخاص فقط. لا تضع المفتاح الحقيقي هنا.
- مصادر الاحتفاظ: `DATA_INVENTORY.md` يسجل فحص 26 نوفمبر 2026: managed daily backups لمدة 30 يوم، وexport bucket بدورة حذف 30 يوم. `src/lib/server/firestore-backup.ts` ينشئ 30 يوم ويرفع المدد الأقل فقط؛ لا يخفض أي مدة أطول. قبل الاعتماد على النص المنشور، تأكد أن إعداد الإنتاج لم يتغير منذ الفحص؛ هذا التغيير لم يفحص حساب Google Cloud الحي.
- النص يفرق بين حذف محتوى العميل من الأنظمة الحية خلال 30 يوم، وانتهاء النسخ الاحتياطية خلال 30 يوم بعد الحذف، وبين سجلات الإرسال والإثبات التشغيلي التي لا يوجد لها انتهاء تلقائي.
