# سند — ملف التقديم على تحقق Google (C5)

**إمتى:** بعد أول إيميل تجريبي يتبعت فعلاً من موبايل موظف (هدف D2). قبل كده Google هيرفض لأن الفيديو لازم يورّي التطبيق شغّال.
**ليه:** من غير تحقق، Google بيوقف بعد **100 مستخدم جديد** (DECISIONS #46) وبيظهر للعميل شاشة «Google hasn't verified this app». الصلاحية `gmail.send` نوعها **Sensitive** مش Restricted، يعني **مفيش تقييم أمني CASA**، والمراجعة بتاخد لحد 10 أيام تقريباً.
**ممنوع:** نوزّع المستخدمين على أكتر من مشروع OAuth عشان نهرب من حد الـ 100 (خطر على الحساب كله).

## 1) قبل التقديم — قائمة الفحص

| # | البند | الحالة |
|---|---|---|
| 1 | `https://sanad.cveeez.net/` بتفتح من غير تسجيل دخول، اسمها **Sanad by CVeeez** (نفس اسم شاشة الموافقة)، وبتشرح استخدام Gmail | ✅ شغالة (2026-11-26) |
| 2 | `/privacy` فيها: البيانات اللي بنجمعها، استخدام Gmail، التخزين والتشفير، المسح، **جملة Limited Use** | ✅ شغالة |
| 3 | `/terms` | ✅ شغالة |
| 4 | `SANAD_CONTACT_EMAIL` متحطّ على السيرفر (بيظهر في صفحة الخصوصية) | ✅ متحط |
| 5 | Search Console: ملكية `cveeez.net` متأكدة بنفس حساب Google اللي عليه المشروع | ⏳ خطوة 2 تحت |
| 6 | شاشة الموافقة في `cveeez-sanad`: نفس الروابط، Authorized domain = `cveeez.net`، الصلاحيات التلاتة بس | ✅ معمولة (`GOOGLE_SETUP.md`) |
| 7 | «Publish app» (من Testing لـ In production). **مهم:** في وضع Testing صلاحية الربط بتخلص بعد 7 أيام | ⏳ الإرسال التجريبي نجح 2026-11-26، فاتفتح |
| 8 | فيديو التجربة على YouTube (Unlisted) | ⏳ خطوة 3 تحت |

## 2) Search Console (إثبات ملكية الدومين)

1. افتح https://search.google.com/search-console بحساب `alkharfy.khalifa2` (نفس صاحب المشروع).
2. Add property ← **Domain** ← اكتب `cveeez.net` ← Continue.
3. هيديك سجل TXT شكله `google-site-verification=…` ← في Cloudflare ← DNS ← Add record: Type `TXT` · Name `@` · Content = النص ده ← Save.
4. ارجع لـ Search Console ← Verify. (ممكن ياخد دقايق.)

## 3) سكريبت الفيديو (2–3 دقايق، بالإنجليزي على الشاشة)

Google بيطلب يشوف: شاشة الموافقة كاملة **وشريط العنوان فيه client_id**، وكل صلاحية بتتستخدم إزاي جوه التطبيق.

**السكريبت ده بيستخدم صفحة الأدمن** (`dash.cveeez.net/dashboard/sanad/gmail`)، لأن سند على واتساب لسه مقفول. اللينك اللي العميل هياخده على واتساب هو نفس صفحة الربط بالظبط.
- **الشاشات عربي:** اكتب على الشاشة جملة إنجليزي قصيرة لكل خطوة (المقترح بين القوسين).
- **قبل ما تسجّل:** علّم إيميل التجربة الأولاني في Outlook «ليس بريد غير هام»، عشان إيميل الفيديو يوصل الـ Inbox.

1. **(0:00)** افتح `https://sanad.cveeez.net` في Chrome. وضّح اسم Sanad by CVeeez ولينك Privacy. ("Sanad by CVeeez — home page and privacy policy")
2. **(0:15)** في صفحة الأدمن دوس «لينك ربط حسابي» وافتح اللينك. ("Customers receive this same connect link from Sanad on WhatsApp")
3. **(0:30)** صفحة «اربط Gmail»، ودوس «ربط Gmail». ("The user starts the connection")
4. **(0:40)** صفحة Google:
   - **اعمل zoom على شريط العنوان** لحد ما الـ `client_id=…apps.googleusercontent.com` يبان.
   - اختار الحساب، ووقف على شاشة الصلاحيات: «Send email on your behalf» + الإيميل.
   - علّم، وبعدين Continue.
   - ("OAuth consent: only gmail.send + email address")
5. **(1:05)** صفحة «تم الربط ✅»، وبعدها صفحة الأدمن بتقول «مربوط» وفيها الإيميل. ("Connected — Sanad shows which address will send")
6. **(1:20)** دوس «إرسال تجريبي»:
   - افتح Gmail الموظف، وورّي إن فولدر **Sent** فيه الإيميل والـ PDF.
   - افتح صندوق الاستلام عند المستلم (`alkharfy@outlook.com`) وورّي نفس الإيميل.
   - ("One email is sent from the user's own Gmail, with the CV PDF attached")
7. **(1:50)** اكتب على الشاشة: "Sanad never reads, deletes or modifies email; it only sends applications the user approved."
8. **(2:05)** الفصل:
   - دوس «فصل حسابي» في صفحة الأدمن.
   - افتح myaccount.google.com/permissions، وورّي إن Sanad اختفى.
   - ("Disconnect revokes the access at Google. Customers send «افصل الإيميل» on WhatsApp")
   - بعد التسجيل اربط الحساب تاني لو محتاجه.

## 4) النصوص اللي هتتلصق في فورم Google (بالإنجليزي)

**App purpose (Branding / verification form):**
> Sanad by CVeeez is a paid job-search assistant on WhatsApp for job seekers in Egypt. Every working day it finds jobs that match the user, tailors the user's CV to each job, and lists them. For jobs whose post shows an apply email address, Sanad sends the application from the user's own Gmail account, with the tailored CV attached, after the user approves it (or after the user explicitly switches on autopilot). Users connect Gmail through a link Sanad sends on WhatsApp.

**Why `https://www.googleapis.com/auth/gmail.send`:**
> Sanad's core feature is sending job applications from the user's own mailbox, so employers receive the application from the candidate's address and replies go straight to the candidate. Sanad only creates and sends new messages: one email per job the user approved, to the employer address shown in the job post, with the user's CV as a PDF attachment. It never reads, searches, labels, drafts or deletes email. A narrower scope is not available: `gmail.send` is the minimum Gmail scope that allows sending. `gmail.compose` or `gmail.modify` would grant more access than needed, and sending through our own mail server would not come from the candidate's address.

**Why `openid` and `email`:**
> To show the user which Google account is connected, and to confirm on WhatsApp which address will send their applications.

**Data handling (security questions):**
> Refresh tokens are encrypted with AES-256-GCM using a per-token data key wrapped by Google Cloud KMS; every decryption is audit-logged. Tokens are never logged and never sent to any third party or AI provider. Users can disconnect at any time (WhatsApp command or Google account permissions); we then revoke the token at Google and delete it. Account deletion requests are completed within 30 days.

**Limited Use:** الجملة موجودة في `/privacy`:
> Sanad's use and transfer to any other app of information received from Google APIs will adhere to the Google API Services User Data Policy, including the Limited Use requirements.

## 5) خطوات التقديم

1. Google Cloud ← `cveeez-sanad` ← Google Auth Platform ← **Audience** ← «Publish app» ← Confirm.
2. **Verification center** ← «Prepare for verification» ← راجع البراندنج ← الصق النصوص من (4) ← حط لينك الفيديو ← Submit.
3. Google بيبعت أسئلة على إيميل التواصل: ابعتلي أي رسالة منهم وأنا أكتب الرد.
4. لحد ما التحقق يخلص: الحد 100 مستخدم جديد، والعميل بيشوف شاشة «unverified» ويدوس Advanced ← Go to sanad.cveeez.net.
